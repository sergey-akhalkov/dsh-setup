/**
 * Task identity for the task-review workflow. A stable id derives from the
 * whitespace-normalized task text; these helpers compute it locally so the
 * engine can name the task a `tasks.md` change just checked without a new event
 * field.
 */
/** Stable 16-hex id of one numbered task's text. */
export declare function taskIdOf(text: string): string;
/** The checked `- [x] N.N text` task ids, in file order. */
export declare function checkedTaskIds(markdown: string): string[];
/** The checked task ids of one change, or undefined when its tasks.md is unreadable. */
export declare function checkedTaskIdsOf(workspace: string, change: string): string[] | undefined;
/** True only while the task is checked in the live tasks.md. */
export declare function isTaskChecked(workspace: string, change: string, taskId: string): boolean;
export interface NumberedTask {
    readonly id: string;
    readonly number: string;
    readonly text: string;
}
/** One numbered task by its stable id, checked or not. */
export declare function findTaskOf(markdown: string, taskId: string): NumberedTask | undefined;
/** One numbered task of one change, or undefined when tasks.md is unreadable. */
export declare function taskOf(workspace: string, change: string, taskId: string): NumberedTask | undefined;
/** One numbered task line with its checkbox state. */
export interface NumberedTaskLine extends NumberedTask {
    readonly checked: boolean;
}
/** Every numbered task in file order, checked or not. */
export declare function numberedTasks(markdown: string): NumberedTaskLine[];
/** How a lane's worker runs: a `write` lane needs its own worktree root. */
export type TaskLaneMode = 'read' | 'write';
/** One level-2 lane heading: its title, owned paths, and unchecked tasks. */
export interface TaskLaneView {
    readonly n: number;
    readonly title: string;
    readonly owned: readonly string[];
    readonly unchecked: readonly string[];
    readonly checked: readonly string[];
    /** Whether the title carries `serial`. Only the tail form is excluded from work. */
    readonly serial: boolean;
    /** `read` only when the heading says so; everything else is write-scoped. */
    readonly mode: TaskLaneMode;
    /** The `resource:` entries the heading names, e.g. `resource:stand`. */
    readonly resources: readonly string[];
    /** The plan tail: the last heading, labelled `serial`, naming a resource. */
    readonly tail: boolean;
}
/**
 * Parse the level-2 headings as lanes. A heading's backticked path-like tokens
 * are its owned paths; `mode:` and `resource:` annotations are metadata, not
 * paths. The numbered tasks until the next level-2 heading belong to it. A
 * heading is a serial tail only when it is the last heading and names a shared
 * resource; a middle or bare `serial` heading stays ordinary work.
 */
export declare function taskLanes(markdown: string): TaskLaneView[];
/**
 * The plan tail while an earlier unfinished lane still holds it: its exclusion
 * is positional, so a middle serial lane and a peer that drops its own resource
 * but stays unfinished both hold the tail.
 */
export declare function heldSerialTail(lanes: readonly TaskLaneView[], preambleUnchecked?: number): TaskLaneView | undefined;
/** Unchecked numbered tasks that appear before the first level-2 heading. */
export declare function unfinishedPreambleTasks(markdown: string): number;
/** One `tasks.md` level-2 section with its numbered tasks and checked coverage. */
export interface TaskSection {
    readonly key: string;
    readonly title: string;
    readonly tasks: readonly NumberedTaskLine[];
    readonly covered: readonly NumberedTaskLine[];
    readonly unchecked: readonly NumberedTaskLine[];
}
/**
 * The stable 16-hex record id a section run's evidence path names in place of a
 * task id. It is not a task id: the section record covers several tasks.
 */
export declare function sectionRecordId(key: string): string;
/**
 * The bounded selector a panel command advertises: a distinct `id:` form, so a
 * literal heading that happens to equal another section's record id keeps its
 * own meaning for explicit starts.
 */
export declare function sectionSelector(key: string): string;
/** Every level-2 section with its numbered tasks, checked or not; the untitled
 * leading group carries the tasks before the first heading. */
export declare function taskSections(markdown: string): TaskSection[];
/**
 * Resolve a section selector against the level-2 task groups: the heading
 * number (`1`), its wildcard form (`1.x`), the normalized or bare title, or
 * `untitled`. Every rejection names the available sections.
 */
/**
 * Whether a section key selects exactly one section through the resolver the
 * review start uses. A key can be unique as a string yet ambiguous to the
 * resolver: its bare title collides case-insensitively with another heading.
 */
export declare function sectionSelectable(markdown: string, key: string): boolean;
export declare function resolveTaskSection(markdown: string, wanted: string, change: string): TaskSection;
/**
 * Re-resolve one section by key and prove its submitted covered ids are still
 * checked; a changed set or checkbox needs a fresh review, never a widened one.
 */
export declare function sectionCoverage(markdown: string, key: string, taskIds: readonly string[]): {
    readonly section: TaskSection;
    readonly covered: NumberedTaskLine[];
} | {
    readonly error: string;
};
/**
 * The code paths one review unit's plan headings own, used to scope its review
 * digest: a section uses its own heading, a task its enclosing heading, and a
 * whole-scope unit every heading. An unrelated file outside these paths must not
 * make a settled unit due again.
 */
export declare function reviewOwnedPaths(markdown: string, unit?: {
    readonly sectionKey?: string;
    readonly taskId?: string;
}): readonly string[];
