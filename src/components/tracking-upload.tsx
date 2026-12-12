"use client";

import { useRef, useState } from "react";
import type { TrackingRunInfo } from "@/tracking/types";
import { TrackingUploadOutcomeUnknownError, uploadTrackingFolder, type UploadProgress } from "@/tracking/upload";
import { Button } from "@/components/ui/button";

interface Props {
  filmId: string;
  disabled: boolean;
  onBusy: (busy: boolean) => void;
  onUploaded: (run: TrackingRunInfo) => void;
  /** Not the main action: "Track this film" is offered beside it. */
  quiet?: boolean;
}

function progressText(p: UploadProgress): string {
  if (p.stage === "header") return "Checking header.json...";
  if (p.stage === "chunks") return `Uploading chunks: ${p.done} of ${p.total}`;
  return `Checking and saving ${p.total} chunks...`;
}

/** How far along the bar is: chunks are the bulk of the work; finishing fills it and pulses. */
function fraction(p: UploadProgress): number {
  if (p.stage === "chunks") return p.total ? p.done / p.total : 1;
  return p.stage === "saving" ? 1 : 0;
}

/** Upload a finished tracker job's result folder from the coach's computer, part by part. */
export function TrackingUpload({ filmId, disabled, onBusy, onUploaded, quiet = false }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null);

  async function upload(list: FileList) {
    const files = Array.from(list, (file) => ({
      path: file.webkitRelativePath || file.name,
      file,
    }));
    const controller = new AbortController();
    abort.current = controller;
    setNotice(null);
    setProgress({ stage: "header" });
    onBusy(true);
    try {
      onUploaded(
        await uploadTrackingFolder(filmId, files, {
          onProgress: setProgress,
          signal: controller.signal,
        }),
      );
    } catch (e) {
      setNotice(
        controller.signal.aborted
          ? { text: "Upload cancelled. The film's tracking is unchanged.", error: false }
          : e instanceof TrackingUploadOutcomeUnknownError
            ? { text: e.message, error: true }
            : {
              text: `${(e instanceof Error ? e.message : "The upload failed").replace(/\.$/, "")}. The film's tracking is unchanged.`,
              error: true,
            },
      );
    } finally {
      abort.current = null;
      setProgress(null);
      onBusy(false);
    }
  }

  const uploading = progress !== null;
  return (
    <div className="space-y-2">
      <input
        ref={(el) => {
          input.current = el;
          // Pick the folder, not single files: a job is header.json plus a chunks/ folder.
          if (el) el.webkitdirectory = true;
        }}
        id="tracking-folder"
        type="file"
        multiple
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          const files = e.target.files;
          if (files?.length) void upload(files);
          e.target.value = "";
        }}
      />
      {uploading ? (
        <div className="space-y-2" aria-live="polite">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-foreground">{progressText(progress)}</span>
            <Button variant="outline" type="button" onClick={() => abort.current?.abort()} disabled={progress.stage === "saving"}>
              Cancel
            </Button>
          </div>
          <div
            role="progressbar"
            aria-label="Upload progress"
            aria-valuemin={0}
            aria-valuemax={progress.stage === "chunks" ? progress.total : undefined}
            aria-valuenow={progress.stage === "chunks" ? progress.done : undefined}
            className="h-2 w-full max-w-md overflow-hidden rounded-full bg-muted"
          >
            <div
              className={`h-full rounded-full bg-primary transition-[width] duration-200 ${progress.stage === "saving" ? "animate-pulse" : ""}`}
              style={{ width: `${Math.round(fraction(progress) * 100)}%` }}
            />
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant={quiet ? "outline" : "default"} type="button" disabled={disabled} onClick={() => input.current?.click()}>
            Upload result folder
          </Button>
          <span className="text-muted-foreground">
            Pick the finished job&apos;s <code>result</code> folder, in the tracker&apos;s data folder under{" "}
            <code>jobs\&lt;job id&gt;</code>.
          </span>
        </div>
      )}
      {notice &&
        (notice.error ? (
          <p role="alert" className="rounded-lg bg-negative-bg p-2 text-negative">
            {notice.text}
          </p>
        ) : (
          <p role="status" className="text-muted-foreground">
            {notice.text}
          </p>
        ))}
    </div>
  );
}
