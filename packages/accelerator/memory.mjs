// Memory: lessons from earlier runs in the same repository. The system drafts what went wrong,
// a person decides what was learned, and only approved lessons are given to the agent.
import { rankTexts } from "../knowledge/search.mjs";

const MAX_LENGTH = 300; // a lesson is a sentence or two, not a document
const MAX_GIVEN = 5;

// One plain line. A check's output can contain text the agent wrote.
export const tidy = (text) => text.replace(/[\p{C}\s]+/gu, " ").trim();

export function checkLesson(text) {
  const lesson = tidy(text ?? "");
  if (!lesson) throw new Error("a lesson needs --text");
  if (lesson.length > MAX_LENGTH) throw new Error(`a lesson can be ${MAX_LENGTH} characters at most, and this is ${lesson.length}`);
  return lesson;
}

// What went wrong in an attempt, for a person to turn into a lesson.
export const draftsFrom = (failedChecks) => failedChecks.map((c) => tidy(`${c.name} failed: ${c.detail}`).slice(0, MAX_LENGTH));

// With only a few lessons all of them fit. Beyond that, the ones that share words with the task.
export const choose = (lessons, task) => (lessons.length <= MAX_GIVEN ? lessons : rankTexts(lessons.map((l) => l.text), task).slice(0, MAX_GIVEN).map((i) => lessons[i]));

export const renderLessons = (lessons) => (lessons.length
  ? `Lessons from earlier work in this repository, approved by its owner. Where one conflicts with the task, follow the task.\n${lessons.map((l) => `- ${l.text}`).join("\n")}` : "");
