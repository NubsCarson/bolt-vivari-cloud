import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  applySchema,
  createDbRepositories,
  createNodeSqliteDbStore,
  type DbRepositories,
  type DbStore,
} from "../src/index.ts";

let db: DbStore;
let repos: DbRepositories;
let userId: string;
let projectId: string;

const labels = () => repos.snapshots.listByWorkspaceId(projectId).map((item) => item.label ?? `v${String(item.version)}`);
const save = (text: string, options: { readonly label?: string; readonly handEdit?: boolean } = {}) => {
  vi.advanceTimersByTime(1_000);
  const saved = repos.snapshots.save(projectId, userId, { "src/App.tsx": text }, { maxSnapshots: 5, ...options });
  if (!saved) throw new Error("The version was not saved");
  return saved;
};
const newestText = () => {
  const newest = repos.snapshots.getLatest(projectId);
  return newest ? repos.snapshots.getFilesBySnapshotId(newest.id)?.["src/App.tsx"] : undefined;
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: 1_000_000 });
  db = createNodeSqliteDbStore(":memory:");
  repos = createDbRepositories(db);
  userId = repos.users.upsertDemoUser({ email: "v@example.test", name: "V", avatarUrl: null }).id;
  projectId = repos.workspaces.create({ userId, title: "Bookworm" }).id;
});

afterEach(() => {
  db.close();
  vi.useRealTimers();
});

describe("Saved versions and messages of a project", () => {
  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("versions the person named stay longest, every version keeps its number, and the newest one is never removed", () => {
    save("one", { label: "keep me" });
    for (const text of ["two", "three", "four", "five", "six", "seven"]) save(text);
    expect(labels()).toEqual(["keep me", "v4", "v5", "v6", "v7"]);

    save("rewound", { label: "Rewind" });
    for (const text of ["nine", "ten", "eleven", "twelve"]) save(text);
    expect(labels()).toEqual(["keep me", "v9", "v10", "v11", "v12"]);

    for (const label of ["b", "c", "d", "e"]) save(label, { label });
    expect(labels()).toEqual(["keep me", "b", "c", "d", "e"]);
    save("newest");
    expect(labels()).toEqual(["b", "c", "d", "e", "v17"]);
    expect(newestText()).toBe("newest");
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("the version before the newest one stays too, however many versions have a name", () => {
    save("base");
    for (const label of ["a", "b", "c", "d"]) save(label, { label });
    const before = save("dark red");
    save("other button");
    expect(labels()).toEqual(["b", "c", "d", "v6", "v7"]);
    expect(repos.snapshots.getFilesBySnapshotId(before.id)).toEqual({ "src/App.tsx": "dark red" });

    save("wide");
    expect(labels()).toEqual(["b", "c", "d", "v7", "v8"]);
    save("e", { label: "e" });
    expect(labels()).toEqual(["b", "c", "d", "v8", "e"]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("typing in the editor fills one version, which an answer, a named version or a normal save closes", () => {
    const built = save("built");
    const first = save("typed", { handEdit: true });
    const second = save("typed more", { handEdit: true });
    expect(second).toMatchObject({ id: first.id, version: first.version, createdAt: first.createdAt + 1_000 });
    expect(labels()).toEqual(["v1", "v2"]);
    expect(newestText()).toBe("typed more");
    expect(repos.workspaces.findByIdForUser(projectId, userId)?.lastSnapshotId).toBe(first.id);
    expect(repos.snapshots.getFilesBySnapshotId(built.id)).toEqual({ "src/App.tsx": "built" });

    repos.chatMessages.append({
      workspaceId: projectId,
      role: "assistant",
      content: { text: "This is how it works.", snapshotId: first.id },
    });
    expect(save("typed after the answer", { handEdit: true }).id).not.toBe(first.id);
    expect(repos.snapshots.getFilesBySnapshotId(first.id)).toEqual({ "src/App.tsx": "typed more" });

    save("named", { label: "Before the talk", handEdit: true });
    save("typed again", { handEdit: true });
    expect(labels()).toEqual(["v1", "v2", "v3", "Before the talk", "v5"]);
    save("built again");
    save("and typed", { handEdit: true });
    expect(labels()).toEqual(["v3", "Before the talk", "v5", "v6", "v7"]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("the space that a save frees belongs to the version that goes away", () => {
    save("k".repeat(1_000), { label: "keep me" });
    save("t".repeat(300));
    for (const text of ["three", "four"]) save(text);
    save("h".repeat(700), { handEdit: true });
    const freed = (handEdit: boolean) => repos.snapshots.bytesFreedBySave(projectId, { maxSnapshots: 5, handEdit });
    expect(freed(false)).toBeGreaterThan(300);
    expect(freed(false)).toBeLessThan(600);
    expect(freed(true)).toBeGreaterThan(700);
    expect(freed(true)).toBeLessThan(1_000);
    for (const label of ["a", "b", "c", "d"]) save(label === "a" ? "a".repeat(300) : label, { label });
    save("n".repeat(1_000));
    expect(labels()).toEqual(["a", "b", "c", "d", "v10"]);
    expect(freed(false)).toBeGreaterThan(300);
    expect(freed(false)).toBeLessThan(600);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("a change that is sent again after no answer came stands in the chat once", () => {
    const say = (role: "user" | "assistant", text: string) => ({ workspaceId: projectId, role, content: { text } });
    const texts = () => repos.chatMessages.listByWorkspaceId(projectId).map((item) => item.content.text);
    repos.chatMessages.appendPrompt(say("user", "Build a list"));
    repos.chatMessages.append(say("assistant", "Done"));
    const first = repos.chatMessages.appendPrompt(say("user", "Make it green"));
    expect(repos.chatMessages.appendPrompt(say("user", "Make it green")).id).toBe(first.id);
    expect(texts()).toEqual(["Build a list", "Done", "Make it green"]);
    repos.chatMessages.appendPrompt(say("user", "Make it blue"));
    repos.chatMessages.append(say("assistant", "Blue"));
    repos.chatMessages.appendPrompt(say("user", "Make it blue"));
    expect(texts()).toEqual(["Build a list", "Done", "Make it green", "Make it blue", "Blue", "Make it blue"]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("versions saved before they had numbers go on counting from where they stood", () => {
    for (const text of ["one", "two", "three"]) save(text);
    db.execute("UPDATE workspace_snapshots SET version_no = NULL");
    expect(save("four").version).toBe(4);
    expect(save("five").version).toBe(5);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("versions saved before they had numbers get a fixed number at the next start, and every start after it changes nothing", () => {
    for (const text of ["one", "two", "three", "four"]) save(text, text === "two" ? { label: "keep me" } : {});
    const other = repos.workspaces.create({ userId, title: "Shop" }).id;
    repos.snapshots.save(other, userId, { "index.html": "shop" });
    db.exec("DROP INDEX IF EXISTS idx_snapshots_unnumbered");
    db.exec("ALTER TABLE workspace_snapshots DROP COLUMN version_no");
    db.exec("ALTER TABLE workspace_snapshots DROP COLUMN hand_edit");
    const stored = db.query("SELECT id, workspace_id, manifest_json, label, created_at FROM workspace_snapshots");

    applySchema(db);
    expect(db.query("SELECT id, workspace_id, manifest_json, label, created_at FROM workspace_snapshots")).toEqual(stored);
    expect(newestText()).toBe("four");
    expect(repos.snapshots.listByWorkspaceId(other).map((item) => item.version)).toEqual([1]);
    for (const text of ["five", "six"]) save(text);
    expect(labels()).toEqual(["keep me", "v3", "v4", "v5", "v6"]);
    applySchema(db);
    expect(labels()).toEqual(["keep me", "v3", "v4", "v5", "v6"]);
  });

  // spec/studioSession.md, "Story: Transition from calm chat to self-healing Vivari Studio"
  test("versions without a number between numbered ones never get a number twice", () => {
    for (const text of ["one", "two", "three", "four", "five"]) save(text);
    const numbers = () => repos.snapshots.listByWorkspaceId(projectId).map((item) => item.version);
    db.execute("UPDATE workspace_snapshots SET version_no = NULL WHERE version_no <> 3");
    applySchema(db);
    expect(numbers()).toEqual([1, 2, 3, 6, 7]);
    expect(save("six").version).toBe(8);
  });
});
