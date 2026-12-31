import { useRef, useState } from "react";
import { FileArchive, FolderUp, GitBranch, Upload } from "lucide-react";
import {
  Alert,
  Button,
  Input,
  Label,
  NativeDialog,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@repo/ui";
import {
  extractFolderFiles,
  extractZipArchiveFiles,
  type ImportedProjectBundle,
  listFileNames,
} from "../lib/project-import.ts";
import type { PlatformSnapshot, PlatformStore } from "../state/platform-store.ts";
import { isRealFreeTierAccount } from "../state/types.ts";

export interface ImportProjectDialogProps {
  readonly snapshot: PlatformSnapshot;
  readonly store: PlatformStore;
}

function StagedImportCard({
  stagedBundle,
  projectTitle,
  busy,
  limitLabel,
  onTitleChange,
  onClear,
  onConfirm,
}: {
  readonly stagedBundle: ImportedProjectBundle;
  readonly projectTitle: string;
  readonly busy: boolean;
  readonly limitLabel: string;
  readonly onTitleChange: (value: string) => void;
  readonly onClear: () => void;
  readonly onConfirm: () => void;
}) {
  return (
    <form
      className="flex flex-col gap-3 rounded-xl border border-border bg-surface-chrome/85 p-3.5 shadow-panel"
      onSubmit={(event) => {
        event.preventDefault();
        onConfirm();
      }}
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-medium text-foreground">
          Ready to import {stagedBundle.fileCount}{" "}
          {stagedBundle.fileCount === 1 ? "file" : "files"}
        </span>
        {stagedBundle.skippedCount > 0 && (
          <span className="text-muted-foreground">{stagedBundle.skippedCount} skipped</span>
        )}
      </div>
      {stagedBundle.leftOut.length > 0 && (
        <p className="text-xs break-words text-foreground">
          Left out: {listFileNames(stagedBundle.leftOut)}. The app may not work without{" "}
          {stagedBundle.leftOut.length === 1 ? "it" : "them"}. Only text files saved as UTF-8 can be
          imported. {limitLabel}.
        </p>
      )}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="import-project-title" className="text-xs text-muted-foreground">
          Project name
        </Label>
        <Input
          id="import-project-title"
          name="importProjectTitle"
          value={projectTitle}
          onChange={(event) => onTitleChange(event.target.value)}
          className="h-8 text-xs"
        />
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onClear}>
          Clear
        </Button>
        <Button type="submit" variant="primary" size="sm" loading={busy}>
          Open in Studio
        </Button>
      </div>
    </form>
  );
}

function GitHubImportTab({
  repoUrl,
  branch,
  busy,
  limitLabel,
  onRepoUrlChange,
  onBranchChange,
  onSubmit,
}: {
  readonly repoUrl: string;
  readonly branch: string;
  readonly busy: boolean;
  readonly limitLabel: string;
  readonly onRepoUrlChange: (value: string) => void;
  readonly onBranchChange: (value: string) => void;
  readonly onSubmit: () => void;
}) {
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="import-github-url" className="text-xs text-muted-foreground">
          Public repository URL or owner/repo
        </Label>
        <Input
          id="import-github-url"
          name="importGithubUrl"
          placeholder="https://github.com/owner/repo or owner/repo"
          value={repoUrl}
          disabled={busy}
          onChange={(event) => onRepoUrlChange(event.target.value)}
          className="font-mono text-xs"
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="import-github-branch" className="text-xs text-muted-foreground">
          Branch (optional)
        </Label>
        <Input
          id="import-github-branch"
          name="importGithubBranch"
          placeholder="main"
          value={branch}
          disabled={busy}
          onChange={(event) => onBranchChange(event.target.value)}
          className="font-mono text-xs"
        />
      </div>
      <div className="flex items-center justify-between gap-2 pt-1">
        <span className="text-xs text-muted-foreground">{limitLabel}</span>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          loading={busy}
          disabled={repoUrl.trim().length === 0}
        >
          Import repository
        </Button>
      </div>
    </form>
  );
}

export function ImportProjectDialog({ snapshot, store }: ImportProjectDialogProps) {
  const open = snapshot.openModal === "import";
  const [repoUrl, setRepoUrl] = useState("");
  const [branch, setBranch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stagedBundle, setStagedBundle] = useState<ImportedProjectBundle | null>(null);
  const [projectTitle, setProjectTitle] = useState("");
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const zipInputRef = useRef<HTMLInputElement | null>(null);

  const isFree = isRealFreeTierAccount(snapshot);
  const maxTotalBytes = isFree ? 512 * 1024 : 3 * 1024 * 1024;
  const limitLabel = isFree ? "Up to 120 files · 512 KB on Free" : "Up to 120 files · 3 MB";

  const resetState = () => {
    setError(null);
    setStagedBundle(null);
    setProjectTitle("");
  };

  const attachFolderInput = (node: HTMLInputElement | null) => {
    folderInputRef.current = node;
    if (node) {
      node.setAttribute("webkitdirectory", "");
      node.setAttribute("directory", "");
    }
  };

  const handleGitHubImport = async () => {
    const trimmed = repoUrl.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      const ok = await store.importProjectFromGitHub(trimmed, branch.trim() || undefined);
      if (ok) {
        setRepoUrl("");
        setBranch("");
        resetState();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not import repository.");
    } finally {
      setBusy(false);
    }
  };

  const handleFolderPick = async (fileList: FileList) => {
    setBusy(true);
    setError(null);
    try {
      const bundle = await extractFolderFiles(fileList, { maxTotalBytes });
      if (bundle.fileCount === 0) {
        setError("No readable text files found in that folder.");
        setStagedBundle(null);
      } else {
        setStagedBundle(bundle);
        setProjectTitle(bundle.title);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read folder.");
      setStagedBundle(null);
    } finally {
      setBusy(false);
    }
  };

  const handleZipPick = async (file: File) => {
    setBusy(true);
    setError(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const bundle = await extractZipArchiveFiles(bytes, file.name, { maxTotalBytes });
      if (bundle.fileCount === 0) {
        setError("No readable text files found in that ZIP archive.");
        setStagedBundle(null);
      } else {
        setStagedBundle(bundle);
        setProjectTitle(bundle.title);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read ZIP file.");
      setStagedBundle(null);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmStaged = async () => {
    if (!stagedBundle || busy) return;
    setBusy(true);
    setError(null);
    try {
      const ok = await store.importProjectFiles(
        projectTitle.trim() || stagedBundle.title,
        stagedBundle.files,
      );
      if (ok) {
        resetState();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create project.");
    } finally {
      setBusy(false);
    }
  };

  const defaultTab = snapshot.importTab ?? "github";
  const tabsKey = `${defaultTab}:${open ? "open" : "closed"}`;

  return (
    <NativeDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) resetState();
        store.openModal(next ? "import" : null);
      }}
      title="Import project"
      description="Start from a public GitHub repository, a local folder, or a ZIP file."
      className="w-[min(94vw,36rem)]"
    >
      <div className="flex flex-col gap-4">
        <Tabs
          key={tabsKey}
          defaultValue={defaultTab}
          onValueChange={() => resetState()}
          className="flex flex-col gap-4"
        >
          <TabsList className="w-fit">
            <TabsTrigger value="github" className="gap-1.5 text-xs">
              <GitBranch className="size-3.5" aria-hidden="true" />
              <span>GitHub</span>
            </TabsTrigger>
            <TabsTrigger value="folder" className="gap-1.5 text-xs">
              <FolderUp className="size-3.5" aria-hidden="true" />
              <span>Folder</span>
            </TabsTrigger>
            <TabsTrigger value="zip" className="gap-1.5 text-xs">
              <FileArchive className="size-3.5" aria-hidden="true" />
              <span>ZIP</span>
            </TabsTrigger>
          </TabsList>

          {error && <Alert variant="destructive">{error}</Alert>}

          <TabsContent value="github">
            <GitHubImportTab
              repoUrl={repoUrl}
              branch={branch}
              busy={busy}
              limitLabel={limitLabel}
              onRepoUrlChange={setRepoUrl}
              onBranchChange={setBranch}
              onSubmit={() => void handleGitHubImport()}
            />
          </TabsContent>

          <TabsContent value="folder">
            <div className="flex flex-col gap-3">
              <Input
                ref={attachFolderInput}
                id="import-folder-input"
                name="importFolder"
                type="file"
                multiple
                aria-label="Choose local folder"
                className="sr-only"
                onChange={(event) => {
                  if (event.target.files && event.target.files.length > 0) {
                    void handleFolderPick(event.target.files);
                    event.target.value = "";
                  }
                }}
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => folderInputRef.current?.click()}
                className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-surface-chrome/60 px-4 py-7 text-center shadow-inset transition-colors hover:border-input hover:bg-surface-elevated disabled:opacity-50"
              >
                <Upload className="size-5 text-muted-foreground" aria-hidden="true" />
                <span className="text-xs font-medium text-foreground">
                  Choose a folder from your computer
                </span>
                <span className="text-xs text-muted-foreground">
                  Skips node_modules, .git, .env, and binary files · {limitLabel}
                </span>
              </button>
            </div>
          </TabsContent>

          <TabsContent value="zip">
            <div className="flex flex-col gap-3">
              <Input
                ref={zipInputRef}
                id="import-zip-input"
                name="importZip"
                type="file"
                accept=".zip,application/zip"
                aria-label="Choose ZIP archive"
                className="sr-only"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) {
                    void handleZipPick(file);
                    event.target.value = "";
                  }
                }}
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => zipInputRef.current?.click()}
                className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-surface-chrome/60 px-4 py-7 text-center shadow-inset transition-colors hover:border-input hover:bg-surface-elevated disabled:opacity-50"
              >
                <FileArchive className="size-5 text-muted-foreground" aria-hidden="true" />
                <span className="text-xs font-medium text-foreground">
                  Choose a .zip project archive
                </span>
                <span className="text-xs text-muted-foreground">
                  Extracted privately in your browser · {limitLabel}
                </span>
              </button>
            </div>
          </TabsContent>
        </Tabs>

        {stagedBundle && (
          <StagedImportCard
            stagedBundle={stagedBundle}
            projectTitle={projectTitle}
            busy={busy}
            limitLabel={limitLabel}
            onTitleChange={setProjectTitle}
            onClear={resetState}
            onConfirm={() => void handleConfirmStaged()}
          />
        )}
      </div>
    </NativeDialog>
  );
}
