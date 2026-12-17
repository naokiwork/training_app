"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { isWithinLimit, limitMessage } from "@/lib/localdb/limits";
import { exercises as seedExercises } from "@/data/exercises";
import {
  cacheExercises,
  getSessionDetail,
  listCachedExercises,
  upsertSessionWithDetails,
} from "@/lib/localdb/repo";

type Exercise = {
  id: string;
  name: string;
  category?: string | null;
};

type SetRow = {
  reps: number;
  weightKg: number | "";
  rpe: number | "";
  restSeconds: number;
  formQualityFlag: boolean;
};

type ExerciseBlock = {
  exerciseId: string;
  exerciseName: string;
  sets: SetRow[];
};

export function EditLogForm({ sessionId }: { sessionId: string }) {
  const router = useRouter();
  const [date, setDate] = useState("");
  const [painFlag, setPainFlag] = useState(false);
  // Not editable here, but must be kept: saving rewrites the whole session.
  const [notes, setNotes] = useState<string | undefined>(undefined);
  const [exerciseSearch, setExerciseSearch] = useState("");
  const [exercises, setExercises] = useState<Exercise[]>([]);
  const [blocks, setBlocks] = useState<ExerciseBlock[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState("");
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    async function loadInitial() {
      const detail = await getSessionDetail(sessionId);
      if (!detail) {
        setMissing(true);
        setLoaded(true);
        return;
      }
      setDate(detail.date);
      setPainFlag(detail.painFlag);
      setNotes(detail.notes);
      setBlocks(
        detail.exercises.map((exerciseBlock) => ({
          exerciseId: exerciseBlock.exerciseId,
          exerciseName: exerciseBlock.exerciseName,
          sets: exerciseBlock.sets.map((set) => ({
            reps: set.reps,
            weightKg: set.weightKg ?? "",
            rpe: set.rpe ?? "",
            restSeconds: set.restSeconds ?? 90,
            formQualityFlag: set.formQualityFlag,
          })),
        }))
      );
      setLoaded(true);
    }
    void loadInitial();
  }, [sessionId]);

  useEffect(() => {
    async function loadExercises() {
      const cached = await listCachedExercises();
      if (cached.length > 0) {
        setExercises(cached);
        return;
      }
      const fallback = seedExercises.map((exercise) => ({
        id: exercise.id,
        name: exercise.name,
        category: exercise.category,
      }));
      await cacheExercises(fallback);
      setExercises(fallback);
    }
    void loadExercises();
  }, []);

  const filteredExercises = useMemo(() => {
    const normalized = exerciseSearch.trim().toLowerCase();
    if (!normalized) return exercises;
    return exercises.filter((exercise) => exercise.name.toLowerCase().includes(normalized));
  }, [exerciseSearch, exercises]);

  const totalSets = useMemo(
    () => blocks.reduce((sum, block) => sum + block.sets.length, 0),
    [blocks]
  );

  function addExercise(exercise: Exercise) {
    setBlocks((prev) => {
      if (prev.some((block) => block.exerciseId === exercise.id)) return prev;
      return [
        ...prev,
        {
          exerciseId: exercise.id,
          exerciseName: exercise.name,
          sets: [{ reps: 8, weightKg: "", rpe: "", restSeconds: 90, formQualityFlag: false }],
        },
      ];
    });
  }

  function addSet(exerciseId: string) {
    setBlocks((prev) =>
      prev.map((block) => {
        if (block.exerciseId !== exerciseId) return block;
        const last = block.sets[block.sets.length - 1];
        return {
          ...block,
          sets: [
            ...block.sets,
            {
              reps: last.reps,
              weightKg: last.weightKg,
              rpe: last.rpe,
              restSeconds: last.restSeconds,
              formQualityFlag: false,
            },
          ],
        };
      })
    );
  }

  function removeSet(exerciseId: string, setIndex: number) {
    setBlocks((prev) =>
      prev.map((block) => {
        if (block.exerciseId !== exerciseId) return block;
        const nextSets = block.sets.filter((_, index) => index !== setIndex);
        if (nextSets.length === 0) return block;
        return { ...block, sets: nextSets };
      })
    );
  }

  function updateSet(
    exerciseId: string,
    setIndex: number,
    field: keyof SetRow,
    value: SetRow[keyof SetRow]
  ) {
    setBlocks((prev) =>
      prev.map((block) => {
        if (block.exerciseId !== exerciseId) return block;
        const sets = [...block.sets];
        sets[setIndex] = { ...sets[setIndex], [field]: value };
        return { ...block, sets };
      })
    );
  }

  async function saveLog() {
    setError("");
    if (blocks.length === 0 || totalSets === 0) {
      setError("At least one set is required.");
      return;
    }

    for (const block of blocks) {
      for (const set of block.sets) {
        if (!isWithinLimit("reps", set.reps)) {
          setError(limitMessage("reps"));
          return;
        }
        if (set.weightKg !== "" && !isWithinLimit("weightKg", set.weightKg)) {
          setError(limitMessage("weightKg"));
          return;
        }
        if (set.rpe !== "" && !isWithinLimit("rpe", Number(set.rpe))) {
          setError(limitMessage("rpe"));
          return;
        }
        if (!isWithinLimit("restSeconds", set.restSeconds)) {
          setError(limitMessage("restSeconds"));
          return;
        }
      }
    }

    const payload = {
      id: sessionId,
      date,
      painFlag,
      notes,
      exercises: blocks.map((block) => ({
        exerciseId: block.exerciseId,
        sets: block.sets.map((set) => ({
          reps: set.reps,
          weightKg: set.weightKg === "" ? undefined : set.weightKg,
          rpe: set.rpe === "" ? undefined : Number(set.rpe),
          restSeconds: set.restSeconds,
          formQualityFlag: set.formQualityFlag,
        })),
      })),
    };

    setIsSaving(true);
    try {
      const result = await upsertSessionWithDetails(payload);
      setIsSaving(false);
      router.push(`/log?date=${result.date ?? date}`);
      router.refresh();
    } catch {
      setIsSaving(false);
      setError("Update failed.");
      return;
    }
  }

  if (!loaded) {
    return <section className="space-y-4">Loading local session...</section>;
  }

  if (missing) {
    return (
      <section className="space-y-4">
        <p className="text-sm text-rose-400">Session not found on this device.</p>
        <button
          type="button"
          onClick={() => router.push("/log")}
          className="rounded-sm border border-slate-700 px-3 py-1 text-sm"
        >
          Back to Log
        </button>
      </section>
    );
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold">Edit Session</h1>
        <input
          type="date"
          value={date}
          onChange={(event) => setDate(event.target.value)}
          className="rounded-sm border border-slate-700 bg-slate-900 px-3 py-1 text-sm"
        />
        <label className="flex items-center gap-2 text-sm text-slate-300">
          <input
            type="checkbox"
            checked={painFlag}
            onChange={(event) => setPainFlag(event.target.checked)}
          />
          Pain flag
        </label>
      </div>

      <div className="rounded-lg border border-slate-800 p-3">
        <label className="mb-2 block text-sm text-slate-300">Add exercise</label>
        <input
          value={exerciseSearch}
          onChange={(event) => setExerciseSearch(event.target.value)}
          placeholder="Search exercises..."
          className="mb-3 w-full rounded-sm border border-slate-700 bg-slate-900 px-3 py-2 text-sm"
        />
        <div className="flex flex-wrap gap-2">
          {filteredExercises.map((exercise) => (
            <button
              key={exercise.id}
              type="button"
              onClick={() => addExercise(exercise)}
              className="rounded-sm border border-slate-700 px-2 py-1 text-xs text-slate-300 hover:bg-slate-800"
            >
              {exercise.name}
            </button>
          ))}
        </div>
      </div>

      {blocks.map((block) => (
        <article key={block.exerciseId} className="rounded-lg border border-slate-800 p-3">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="font-semibold">{block.exerciseName}</h2>
            <button
              type="button"
              onClick={() => addSet(block.exerciseId)}
              className="rounded-sm border border-slate-700 px-2 py-1 text-xs"
            >
              Add Set
            </button>
          </div>
          <div className="space-y-2">
            {block.sets.map((set, setIndex) => (
              <div key={`${block.exerciseId}-${setIndex}`} className="grid gap-2 md:grid-cols-7">
                <input
                  type="number"
                  min={0}
                  max={500}
                  value={set.reps}
                  onChange={(event) =>
                    updateSet(block.exerciseId, setIndex, "reps", Number(event.target.value))
                  }
                  className="rounded-sm border border-slate-700 bg-slate-900 px-2 py-1 text-sm"
                />
                <input
                  type="number"
                  min={0}
                  max={1000}
                  step={0.5}
                  placeholder="Weight kg"
                  aria-label="Weight (kg)"
                  value={set.weightKg}
                  onChange={(event) =>
                    updateSet(
                      block.exerciseId,
                      setIndex,
                      "weightKg",
                      event.target.value === "" ? "" : Number(event.target.value)
                    )
                  }
                  className="rounded-sm border border-slate-700 bg-slate-900 px-2 py-1 text-sm"
                />
                <input
                  type="number"
                  min={0}
                  max={10}
                  step={0.5}
                  placeholder="RPE"
                  value={set.rpe}
                  onChange={(event) =>
                    updateSet(
                      block.exerciseId,
                      setIndex,
                      "rpe",
                      event.target.value === "" ? "" : Number(event.target.value)
                    )
                  }
                  className="rounded-sm border border-slate-700 bg-slate-900 px-2 py-1 text-sm"
                />
                <input
                  type="number"
                  min={0}
                  max={3600}
                  placeholder="Rest sec"
                  value={set.restSeconds}
                  onChange={(event) =>
                    updateSet(
                      block.exerciseId,
                      setIndex,
                      "restSeconds",
                      Number(event.target.value)
                    )
                  }
                  className="rounded-sm border border-slate-700 bg-slate-900 px-2 py-1 text-sm"
                />
                <label className="flex items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={set.formQualityFlag}
                    onChange={(event) =>
                      updateSet(
                        block.exerciseId,
                        setIndex,
                        "formQualityFlag",
                        event.target.checked
                      )
                    }
                  />
                  Form issue
                </label>
                <button
                  type="button"
                  onClick={() => removeSet(block.exerciseId, setIndex)}
                  className="rounded-sm border border-rose-800 px-2 py-1 text-xs text-rose-300"
                >
                  Delete Set
                </button>
              </div>
            ))}
          </div>
        </article>
      ))}

      {error ? <p className="text-sm text-rose-400">{error}</p> : null}

      <button
        type="button"
        onClick={saveLog}
        disabled={isSaving}
        className="rounded-sm bg-emerald-600 px-3 py-2 text-sm text-white disabled:opacity-50"
      >
        {isSaving ? "Saving..." : "Update Session"}
      </button>
    </section>
  );
}
