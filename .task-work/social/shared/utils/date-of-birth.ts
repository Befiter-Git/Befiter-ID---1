export interface DateOfBirthAgeResult {
  age: number;
  isValid: boolean;
  error?: string;
}

/** Validate a date-only DOB and derive the age using local calendar dates. */
export function calculateAgeFromDateOfBirth(
  value: unknown,
  today = new Date(),
): DateOfBirthAgeResult {
  if (typeof value !== "string" || !value.trim()) {
    return { age: 0, isValid: false, error: "Date of birth is required" };
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return { age: 0, isValid: false, error: "Use YYYY-MM-DD format" };

  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const birthDate = new Date(year, month, day);
  if (
    Number.isNaN(birthDate.getTime()) ||
    birthDate.getFullYear() !== year ||
    birthDate.getMonth() !== month ||
    birthDate.getDate() !== day
  ) {
    return { age: 0, isValid: false, error: "Enter a valid date of birth" };
  }

  const todayDate = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  if (birthDate > todayDate) {
    return { age: 0, isValid: false, error: "Birth date cannot be in the future" };
  }

  let age = today.getFullYear() - year;
  if (today.getMonth() < month || (today.getMonth() === month && today.getDate() < day)) age--;
  if (age < 13) return { age, isValid: false, error: "You must be at least 13 years old" };
  if (age > 120) return { age, isValid: false, error: "Please enter a valid birth date" };
  return { age, isValid: true };
}

export function deriveAgeFromDateOfBirth(value: unknown, today = new Date()): number | null {
  const result = calculateAgeFromDateOfBirth(value, today);
  return result.isValid ? result.age : null;
}
