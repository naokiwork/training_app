import { getLocalDb } from "@/lib/localdb/db";

const SCHEMA_VERSION = 1;

type BackupPayload = {
  schemaVersion: number;
  exportedAt: string;
  data: {
    sessions: unknown[];
    sessionExercises: unknown[];
    sets: unknown[];
    exercises: unknown[];
    meta: unknown[];
  };
};

export async function exportLocalBackup(): Promise<BackupPayload> {
  const db = await getLocalDb();
  const [sessions, sessionExercises, sets, exercises, meta] = await Promise.all([
    db.getAll("sessions"),
    db.getAll("sessionExercises"),
    db.getAll("sets"),
    db.getAll("exercises"),
    db.getAll("meta"),
  ]);

  return {
    schemaVersion: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    data: { sessions, sessionExercises, sets, exercises, meta },
  };
}

// --- Backup validation -------------------------------------------------------
// Every record is checked before anything is written, so a broken or tampered
// backup file is rejected as a whole instead of half-replacing the user's data.

type Rec = Record<string, unknown>;

const MAX_RECORDS_PER_STORE = 100_000;
const MAX_STRING_LENGTH = 10_000;

const isRecord = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= MAX_STRING_LENGTH;
const isNum = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const isBool = (v: unknown) => typeof v === "boolean";
// Optional fields may be missing, or null (JSON turns NaN into null on export).
const optional = (check: (v: unknown) => boolean) => (v: unknown) => v === undefined || v === null || check(v);
const optStr = optional((v) => typeof v === "string" && v.length <= MAX_STRING_LENGTH);
const optNum = optional(isNum);

type FieldChecks = Record<string, (v: unknown) => boolean>;

const RECORD_FIELDS: Record<keyof BackupPayload["data"], FieldChecks> = {
  sessions: { id: isStr, date: isStr, notes: optStr, painFlag: isBool, createdAt: isNum, updatedAt: isNum },
  sessionExercises: {
    id: isStr, sessionId: isStr, exerciseId: isStr, exerciseOrder: isNum, createdAt: isNum, updatedAt: isNum,
  },
  sets: {
    id: isStr, sessionExerciseId: isStr, setOrder: isNum, reps: isNum, weightKg: optNum, rpe: optNum,
    restSeconds: optNum, formQualityFlag: isBool, createdAt: isNum, updatedAt: isNum,
  },
  exercises: { id: isStr, name: isStr, category: optStr, updatedAt: isNum },
  meta: { key: isStr, value: () => true },
};

function assertRecords(store: keyof BackupPayload["data"], rows: unknown) {
  if (!Array.isArray(rows)) throw new Error(`Invalid backup: "${store}" must be a list.`);
  if (rows.length > MAX_RECORDS_PER_STORE) throw new Error(`Invalid backup: too many "${store}" records.`);
  const fields = RECORD_FIELDS[store];
  rows.forEach((row, i) => {
    if (!isRecord(row)) throw new Error(`Invalid backup: ${store}[${i}] is not an object.`);
    for (const [key, check] of Object.entries(fields)) {
      if (!check(row[key])) throw new Error(`Invalid backup: ${store}[${i}].${key} is missing or has the wrong type.`);
    }
  });
}

function assertBackupShape(value: unknown): asserts value is BackupPayload {
  if (!isRecord(value)) throw new Error("Invalid backup file.");
  if (value.schemaVersion !== SCHEMA_VERSION) throw new Error("Unsupported schema version.");
  if (!isRecord(value.data)) throw new Error("Invalid backup payload.");
  for (const store of Object.keys(RECORD_FIELDS) as (keyof BackupPayload["data"])[]) {
    assertRecords(store, value.data[store]);
  }
}

export async function importLocalBackup(value: unknown) {
  assertBackupShape(value); // throws before the database is touched
  const payload = value;
  const db = await getLocalDb();
  const tx = db.transaction(["sessions", "sessionExercises", "sets", "exercises", "meta"], "readwrite");

  await Promise.all([
    tx.objectStore("sessions").clear(),
    tx.objectStore("sessionExercises").clear(),
    tx.objectStore("sets").clear(),
    tx.objectStore("exercises").clear(),
    tx.objectStore("meta").clear(),
  ]);

  for (const row of payload.data.sessions) await tx.objectStore("sessions").put(row as never);
  for (const row of payload.data.sessionExercises) await tx.objectStore("sessionExercises").put(row as never);
  for (const row of payload.data.sets) await tx.objectStore("sets").put(row as never);
  for (const row of payload.data.exercises) await tx.objectStore("exercises").put(row as never);
  for (const row of payload.data.meta) await tx.objectStore("meta").put(row as never);

  await tx.done;
}
