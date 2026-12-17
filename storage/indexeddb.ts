import { getLocalDb } from "@/lib/localdb/db";
import { isIsoDate, isWithinLimit, type LimitedField } from "@/lib/localdb/limits";

const SCHEMA_VERSION = 1;

const STORES = [
  "sessions",
  "sessionExercises",
  "sets",
  "exercises",
  "meta",
  "courseEnrollments",
  "courseProgresses",
] as const;
type StoreName = (typeof STORES)[number];

// Backups made before the course stores were included don't have them.
// They are restored as empty, because an import replaces all local data.
const OPTIONAL_STORES: ReadonlySet<StoreName> = new Set(["courseEnrollments", "courseProgresses"]);

type BackupPayload = {
  schemaVersion: number;
  exportedAt: string;
  data: Record<StoreName, unknown[]>;
};

export async function exportLocalBackup(): Promise<BackupPayload> {
  const db = await getLocalDb();
  const rows = await Promise.all(STORES.map((store) => db.getAll(store)));
  return {
    schemaVersion: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    data: Object.fromEntries(STORES.map((store, i) => [store, rows[i]])) as Record<StoreName, unknown[]>,
  };
}

// --- Backup validation -------------------------------------------------------
// Every record is checked before anything is written, so a broken or tampered
// backup file is rejected as a whole instead of half-replacing the user's data.
// Checks: field types, value ranges (shared with the log forms), date format,
// unique ids, references between records, and the known `meta` entries.

type Rec = Record<string, unknown>;
type Check = (v: unknown) => boolean;

const MAX_RECORDS_PER_STORE = 100_000;
const MAX_STRING_LENGTH = 10_000;

const isRecord = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr: Check = (v) => typeof v === "string" && v.length > 0 && v.length <= MAX_STRING_LENGTH;
const isNum: Check = (v) => typeof v === "number" && Number.isFinite(v);
const isBool: Check = (v) => typeof v === "boolean";
const isIndex: Check = (v) => Number.isInteger(v) && (v as number) >= 0;
const isTimestamp: Check = (v) => isNum(v) && (v as number) >= 0;
const inLimit = (field: LimitedField): Check => (v) => isNum(v) && isWithinLimit(field, v as number);
// Optional fields may be missing, or null (JSON turns NaN into null on export).
const optional = (check: Check): Check => (v) => v === undefined || v === null || check(v);
const optStr = optional((v) => typeof v === "string" && v.length <= MAX_STRING_LENGTH);
const isStrList: Check = (v) => Array.isArray(v) && v.length <= MAX_RECORDS_PER_STORE && v.every(isStr);

type FieldChecks = Record<string, Check>;

const RECORD_FIELDS: Record<Exclude<StoreName, "meta">, FieldChecks> = {
  sessions: {
    id: isStr, date: isIsoDate, notes: optStr, painFlag: isBool, createdAt: isTimestamp, updatedAt: isTimestamp,
  },
  sessionExercises: {
    id: isStr, sessionId: isStr, exerciseId: isStr, exerciseOrder: isIndex,
    createdAt: isTimestamp, updatedAt: isTimestamp,
  },
  sets: {
    id: isStr, sessionExerciseId: isStr, setOrder: isIndex,
    reps: (v) => Number.isInteger(v) && inLimit("reps")(v),
    weightKg: optional(inLimit("weightKg")), rpe: optional(inLimit("rpe")),
    restSeconds: optional(inLimit("restSeconds")),
    formQualityFlag: isBool, createdAt: isTimestamp, updatedAt: isTimestamp,
  },
  exercises: { id: isStr, name: isStr, category: optStr, updatedAt: isTimestamp },
  courseEnrollments: {
    id: isStr, courseId: isStr, startedAt: isIsoDate, currentDayIndex: isIndex, completedDayIds: isStrList,
    createdAt: isTimestamp, updatedAt: isTimestamp,
  },
  courseProgresses: {
    id: isStr, enrollmentId: isStr, sessionId: isStr, dayTemplateIndex: isIndex, completedAt: isTimestamp,
  },
};

// The app stores exactly these `meta` entries (see lib/localdb/repo.ts).
// A Map, not a plain object: a key like "constructor" must not find an inherited property.
const META_VALUES = new Map<string, Check>(Object.entries({
  // { "YYYY-MM-DD": number of sessions that day }
  dailyCounts: (v) => isRecord(v) && Object.entries(v).every(([day, n]) => isIsoDate(day) && isIndex(n)),
  // The last set the user entered. Only types are checked: it is a convenience draft.
  lastSetDraft: (v) =>
    isRecord(v) &&
    isStr(v.exerciseId) && optStr(v.exerciseName) && isNum(v.reps) &&
    optional(isNum)(v.weightKg) && optional(isNum)(v.rpe) && optional(isNum)(v.restSeconds) &&
    optional(isBool)(v.formQualityFlag) && isTimestamp(v.updatedAt),
}));

function fail(message: string): never {
  throw new Error(`Invalid backup: ${message}`);
}

function readStore(data: Rec, store: StoreName): Rec[] {
  const rows = data[store];
  if (rows === undefined && OPTIONAL_STORES.has(store)) return [];
  if (!Array.isArray(rows)) fail(`"${store}" must be a list.`);
  if (rows.length > MAX_RECORDS_PER_STORE) fail(`too many "${store}" records.`);
  rows.forEach((row, i) => {
    if (!isRecord(row)) fail(`${store}[${i}] is not an object.`);
  });
  return rows as Rec[];
}

function checkFields(store: StoreName, rows: Rec[], fields: FieldChecks) {
  rows.forEach((row, i) => {
    for (const [key, check] of Object.entries(fields)) {
      if (!check(row[key])) fail(`${store}[${i}].${key} is missing, has the wrong type, or is out of range.`);
    }
  });
}

function uniqueKeys(store: StoreName, rows: Rec[], keyField: string): Set<string> {
  const keys = new Set<string>();
  rows.forEach((row, i) => {
    const key = row[keyField] as string;
    if (keys.has(key)) fail(`${store}[${i}] repeats the ${keyField} "${key}".`);
    keys.add(key);
  });
  return keys;
}

function checkReferences(store: StoreName, rows: Rec[], field: string, target: StoreName, targetKeys: Set<string>) {
  rows.forEach((row, i) => {
    if (!targetKeys.has(row[field] as string)) {
      fail(`${store}[${i}].${field} points to a ${target} record that is not in the backup.`);
    }
  });
}

/** Validates the whole backup and returns its rows per store. Throws on the first problem. */
function validateBackup(value: unknown): Record<StoreName, Rec[]> {
  if (!isRecord(value)) throw new Error("Invalid backup file.");
  if (value.schemaVersion !== SCHEMA_VERSION) throw new Error("Unsupported schema version.");
  if (!isRecord(value.data)) throw new Error("Invalid backup payload.");
  const data = value.data;

  const rows = Object.fromEntries(STORES.map((store) => [store, readStore(data, store)])) as Record<StoreName, Rec[]>;

  for (const [store, fields] of Object.entries(RECORD_FIELDS) as [Exclude<StoreName, "meta">, FieldChecks][]) {
    checkFields(store, rows[store], fields);
  }
  rows.meta.forEach((row, i) => {
    const check = typeof row.key === "string" ? META_VALUES.get(row.key) : undefined;
    if (!check) fail(`meta[${i}] has an unknown key.`);
    if (!check(row.value)) fail(`meta[${i}] ("${row.key}") has an invalid value.`);
  });

  const ids = Object.fromEntries(
    STORES.map((store) => [store, uniqueKeys(store, rows[store], store === "meta" ? "key" : "id")]),
  ) as Record<StoreName, Set<string>>;

  checkReferences("sessionExercises", rows.sessionExercises, "sessionId", "sessions", ids.sessions);
  checkReferences("sets", rows.sets, "sessionExerciseId", "sessionExercises", ids.sessionExercises);
  checkReferences("courseProgresses", rows.courseProgresses, "enrollmentId", "courseEnrollments", ids.courseEnrollments);
  checkReferences("courseProgresses", rows.courseProgresses, "sessionId", "sessions", ids.sessions);

  return rows;
}

export async function importLocalBackup(value: unknown) {
  const rows = validateBackup(value); // throws before the database is touched
  const db = await getLocalDb();
  const tx = db.transaction(STORES, "readwrite");

  // An import replaces all local data, so every store is cleared, including
  // stores that an older backup file doesn't contain.
  await Promise.all(STORES.map((store) => tx.objectStore(store).clear()));
  for (const store of STORES) {
    for (const row of rows[store]) await tx.objectStore(store).put(row as never);
  }

  await tx.done;
}
