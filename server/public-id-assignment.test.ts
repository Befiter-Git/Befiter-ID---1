import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { Pool } from "pg";
import { assignPublicIdsForIdentities } from "./public-id-assignment";

test("database-backed Public ID assignment handles collision and retry without changing identities or links", async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "development DATABASE_URL must be configured");
  const pool = new Pool({ connectionString, max: 1 });
  const client = await pool.connect();
  const ids = Array.from({ length: 766 }, () => randomUUID());
  let transactionOpen = false;

  try {
    await client.query("BEGIN");
    transactionOpen = true;

    const publicIdTable = await client.query(
      "SELECT to_regclass('public.public_befiter_ids')::text AS table_name",
    );
    assert.ok(publicIdTable.rows[0]?.table_name, "development Public ID schema must exist");

    const names = ids.map((_, index) => `Synthetic Public ID ${index}`);
    const phones = ids.map((_, index) => `+1202555${String(index).padStart(4, "0")}`);
    const emails = ids.map((id) => `public-id-${id}@example.test`);
    const localIds = ids.map((id) => `synthetic-local-${id}`);
    await client.query(
      `INSERT INTO befiter_ids (id, full_name, current_phone, email)
       SELECT id, full_name, current_phone, email
       FROM unnest($1::varchar[], $2::text[], $3::text[], $4::text[])
         AS synthetic(id, full_name, current_phone, email)`,
      [ids, names, phones, emails],
    );
    await client.query(
      `INSERT INTO app_links (befiter_id, app_name, app_user_id)
       SELECT befiter_id, 'public_id_assignment_test', app_user_id
       FROM unnest($1::varchar[], $2::text[])
         AS synthetic(befiter_id, app_user_id)`,
      [ids, localIds],
    );

    // Seed one mapping from the approved synthetic cohort. The next generated
    // candidate collides with the real primary key and must be retried.
    await client.query(
      `INSERT INTO public_befiter_ids (public_befiter_id, befiter_id)
       VALUES ('BF-M-COLL001', $1)`,
      [ids[0]],
    );

    const linksBefore = await client.query(
      `SELECT befiter_id, app_name, app_user_id
       FROM app_links
       WHERE befiter_id = ANY($1::varchar[])
       ORDER BY befiter_id, app_name`,
      [ids],
    );

    let generatedCount = 0;
    const firstPass = await assignPublicIdsForIdentities(
      client,
      ids,
      () => {
        generatedCount += 1;
        if (generatedCount === 1) return "BF-M-COLL001";
        return `BF-M-${generatedCount.toString(36).toUpperCase().padStart(7, "0")}`;
      },
    );
    assert.deepEqual(firstPass, {
      targetCount: 766,
      assigned: 765,
      alreadyAssigned: 1,
    });

    const rows = await client.query(
      `SELECT befiter_id, public_befiter_id
       FROM public_befiter_ids
       WHERE befiter_id = ANY($1::varchar[])
       ORDER BY befiter_id`,
      [ids],
    );
    assert.equal(rows.rows.length, 766);
    assert.equal(new Set(rows.rows.map((row) => row.public_befiter_id)).size, 766);
    assert.equal(
      rows.rows.find((row) => row.befiter_id === ids[0])?.public_befiter_id,
      "BF-M-COLL001",
    );
    assert.notEqual(
      rows.rows.find((row) => row.befiter_id === ids[1])?.public_befiter_id,
      "BF-M-COLL001",
    );

    const retry = await assignPublicIdsForIdentities(client, ids, () => {
      throw new Error("idempotent retry must not generate another Public ID");
    });
    assert.deepEqual(retry, {
      targetCount: 766,
      assigned: 0,
      alreadyAssigned: 766,
    });

    const linksAfter = await client.query(
      `SELECT befiter_id, app_name, app_user_id
       FROM app_links
       WHERE befiter_id = ANY($1::varchar[])
       ORDER BY befiter_id, app_name`,
      [ids],
    );
    assert.deepEqual(linksAfter.rows, linksBefore.rows);

    const identityIdsAfter = await client.query(
      `SELECT id FROM befiter_ids WHERE id = ANY($1::varchar[]) ORDER BY id`,
      [ids],
    );
    assert.deepEqual(identityIdsAfter.rows.map((row) => row.id).sort(), [...ids].sort());

    await client.query("ROLLBACK");
    transactionOpen = false;

    const residue = await client.query(
      `SELECT
         (SELECT count(*) FROM befiter_ids WHERE id = ANY($1::varchar[]))::int AS identities,
         (SELECT count(*) FROM app_links WHERE befiter_id = ANY($1::varchar[]))::int AS app_links,
         (SELECT count(*) FROM public_befiter_ids WHERE befiter_id = ANY($1::varchar[]))::int AS public_ids`,
      [ids],
    );
    assert.deepEqual(residue.rows[0], { identities: 0, app_links: 0, public_ids: 0 });
  } finally {
    if (transactionOpen) await client.query("ROLLBACK").catch(() => undefined);
    client.release();
    await pool.end();
  }
});
