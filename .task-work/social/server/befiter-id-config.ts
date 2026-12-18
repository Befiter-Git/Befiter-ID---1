type BefiterIdConfig = {
  url: string | undefined;
  apiKey: string | undefined;
};

export function resolveBefiterIdConfig(env: NodeJS.ProcessEnv = process.env): BefiterIdConfig {
  const development = env.NODE_ENV === "development";
  const urlKey = development ? "BEFITER_ID_URL_DEV" : "BEFITER_ID_URL";
  const apiKeyKey = development ? "BEFITER_ID_API_KEY_DEV" : "BEFITER_ID_API_KEY";

  return {
    url: env[urlKey],
    apiKey: env[apiKeyKey],
  };
}
