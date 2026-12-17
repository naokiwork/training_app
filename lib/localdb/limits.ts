// Allowed ranges for workout data. Used by the log forms when saving and by the
// backup import, so the app can never export a backup that it would refuse to import.

export const LIMITS = {
  reps: { min: 0, max: 500 },
  weightKg: { min: 0, max: 1000 },
  rpe: { min: 0, max: 10 },
  restSeconds: { min: 0, max: 3600 },
} as const;

export type LimitedField = keyof typeof LIMITS;

export function isWithinLimit(field: LimitedField, value: number) {
  const { min, max } = LIMITS[field];
  return Number.isFinite(value) && value >= min && value <= max;
}

export function limitMessage(field: LimitedField) {
  const label = { reps: "Reps", weightKg: "Weight (kg)", rpe: "RPE", restSeconds: "Rest seconds" }[field];
  const { min, max } = LIMITS[field];
  return `${label} must be between ${min} and ${max}.`;
}

/** A real calendar date in YYYY-MM-DD form (rejects e.g. 2026-02-30). */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
