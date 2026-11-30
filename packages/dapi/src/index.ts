/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */


import type { z } from "zod";

export { defineTool } from "./tool";
export { EDITING_SKILLS, EDITING_SKILL_VERSION, EDITING_STYLE_LIMIT } from "./editing-skills";
export type { EditingSkill, EditingStyle } from "./editing-skills";
export { BRIEF_BEATS, BRIEF_FILE, BRIEF_MARKER, BRIEF_VERSION, SHOT_PLAN_COLUMNS, beatKind, formatScriptLine, formatScriptLines, parseBrief, parseNotes, parseScript, parseTargetSeconds, replaceScript, splitSentences } from "./brief";
export type { Brief, BriefBeat, BriefGoal, BriefNotes, BriefScriptLine } from "./brief";
export {
  CANVAS_COLORS,
  CANVAS_COORD_MAX,
  CANVAS_EXTENT_MAX,
  CANVAS_FILE,
  CANVAS_ITEM_TYPES,
  CANVAS_MAX_BYTES,
  CANVAS_MAX_ITEMS,
  CANVAS_URL_MAX,
  CANVAS_VERSION,
  CanvasColorSchema,
  CanvasFileItemSchema,
  CanvasItemIdSchema,
  CanvasItemSchema,
  CanvasLinkSchema,
  CanvasNoteSchema,
  CanvasPathSchema,
  CanvasSectionSchema,
  CanvasWebUrlSchema,
  FILE_KINDS,
  FileKindSchema,
  isSafeWebUrl,
  kindOfPath,
  newItemId,
  parseCanvas,
  relativizePath,
  resolveItemPath,
  serializeCanvas,
} from "./canvas";
export type {
  CanvasColor,
  CanvasFile,
  CanvasFileItem,
  CanvasItem,
  CanvasItemBase,
  CanvasItemType,
  CanvasLink,
  CanvasNote,
  CanvasParseResult,
  CanvasSection,
  FileKind,
  SerializeCanvasOptions,
} from "./canvas";
export { applyPatch, describeCanvasPatch, diffCanvas, emptyPatch, invertPatch, isEmptyPatch, merge3, patchTouchedIds, rebasePatchInverse } from "./canvas-merge";
export type { CanvasFieldChange, CanvasItemChange, CanvasPatch } from "./canvas-merge";
export {
  CANVAS_GAP,
  CANVAS_SECTION_HEADER,
  CANVAS_SECTION_PADDING,
  boundsOf,
  containsRect,
  defaultSize,
  gridLayout,
  gridSize,
  itemsInSection,
  placeNew,
  rectsOverlap,
  sectionOf,
} from "./canvas-layout";
export type { CanvasPoint, CanvasRect, CanvasSize, GridOptions, PlaceOptions } from "./canvas-layout";
export {
  DEFAULT_STALE_PHRASES,
  SCRIPT_LINT_CODES,
  SCRIPT_LINT_DEFAULT_WPM,
  SCRIPT_LINT_NOTE,
  countWords,
  lintScript,
  profileHints,
  scriptOf,
  voiceStats,
} from "./script-lint";
export type { ScriptLintCode, ScriptLintOptions, ScriptLintReport, VoiceSample, WpmSource } from "./script-lint";
export { SCRIPT_READ_FILE, SCRIPT_READ_TEXT_MAX } from "./tools/script";
export { MEMORY_SAFETY_MESSAGES, USER_SKILL_DIGEST_MAX, renderMemoryDigest, scanMemoryText } from "./memory-safety";
export type { MemoryDigestDocument, MemoryDigestOptions, MemorySafetyCategory, MemoryScan, MemoryScanMode } from "./memory-safety";
export {
  MEMORY_BATCH_MAX,
  MEMORY_ENTRY_ID,
  MEMORY_ENTRY_MAX,
  MEMORY_HISTORY_MAX,
  MEMORY_LIMITS,
  MEMORY_TARGETS,
  MemoryDocument as MemoryDocumentSchema,
} from "./tools/memory";
export type { MemoryTarget } from "./tools/memory";
export { RESERVED_SKILL_PREFIX, USER_SKILL_FOLDERS, USER_SKILL_ID, USER_SKILL_LIMITS } from "./tools/skill-write";
export type { Tool, GenericTool, Environment } from "./tool";

export { catalog, tools, toolByName, isToolName } from "./catalog";
export type { AnyTool, ToolName, ToolByName, ToolInput, ToolArgs, ToolOutput, ToolResult } from "./catalog";

export { Time, NonNegativeTime, TIME_FORMS, countToolFramesAt } from "./time";
export type { TimeInput } from "./time";

export { DapiError, isDapiError } from "./errors";
export type { DapiErrorCode } from "./errors";

export { MAX_FRAMES_PER_SHEET, Bytes } from "./schemas";

export { MCP_HOST, MCP_PORT, MCP_PATH, MCP_URL } from "./mcp";
export { JSON_SCHEMA_DIALECT, toolJsonSchemas } from "./json-schema";
export type { ToolJsonSchemas } from "./json-schema";
export { DAPI_WIRE } from "./ipc";
export type { DapiCall, DapiCancel, DapiReply } from "./ipc";
export { FRAME_CAP } from "./tools/grab";
export { ACCURATE_MODEL_DOWNLOAD, TRANSCRIBE_MODELS, TRANSCRIBE_QUALITIES } from "./tools/transcribe";
export type { TranscribeQuality } from "./tools/transcribe";
export {
  ANALYZE_DEPTHS,
  ANALYZE_FOCUS,
  ANALYZE_FRAME_BUDGET,
  ANALYZE_JOB_SECONDS,
  ANALYZE_MAX_SECONDS,
  ANALYZE_PROMPT_MAX,
  ANALYZE_SECTION_LIMIT,
  ANALYZE_STATUS_WAIT_SECONDS,
} from "./tools/analyze";
export type { AnalyzeDepth, AnalyzeFocus } from "./tools/analyze";
export { SEGMENT_DEFAULT_WAIT_SECONDS, SEGMENT_MAX_WAIT_SECONDS, flattenSegmentJob, segmentRequest } from "./tools/segment";
export type { SegmentAnswer } from "./tools/segment";
export { CONTEXT_JOB_LIMIT } from "./tools/context";
export {
  CANVAS_ACTIONS_NEEDING_REVISION,
  CANVAS_EDIT_ACTIONS,
  CANVAS_EDIT_MAX_ACTIONS,
  CANVAS_NOTE_MAX,
  CANVAS_READ_DEFAULT_LIMIT,
  CANVAS_READ_MAX_LIMIT,
  CANVAS_TITLE_MAX,
  CanvasEditAction,
  CanvasReadItem,
  CanvasRevision,
} from "./tools/canvas";
export { ISSUE_LOG_TAIL } from "./tools/report";
export { LOG_TAIL, LOG_MESSAGE_MAX } from "./tools/logs";
export { FONT_LIMIT } from "./tools/fonts";
export { generatedPath } from "./tools/generate";
export { WEB_MEDIA_LIMIT, WEB_MEDIA_PREVIEWS } from "./tools/web-media";
export { GEMINI_MAX_SECONDS, GEMINI_MAX_UPLOAD_BYTES, GEMINI_QUESTION_MAX, GEMINI_SENT, GEMINI_STATES, GEMINI_WAIT_SECONDS } from "./tools/gemini";
export { SOUND_ACTIONS, SOUND_ANALYZE_FIELDS } from "./tools/sound";
export type { SoundAction } from "./tools/sound";
export {
  AUDIO_CATALOG_ID_PREFIXES,
  AUDIO_CATALOG_LIST_MAX,
  AUDIO_CATALOG_PERSONAL_BYTES,
  AUDIO_CATALOG_PERSONAL_MAX,
  AudioCatalogFile,
  CATALOG_PATCH_FIELDS,
  CatalogPatch,
  PersonalCatalogFile,
  SfxCategory,
} from "./tools/audio-catalog";
export { MEDIA_SEARCH_LIMIT, MEDIA_SEARCH_PREVIEWS, MEDIA_MAX_HEIGHTS } from "./tools/media";
export {
  LOCAL_JOB_PREFIX,
  LOCAL_MODELS,
  LOCAL_MODEL_IDS,
  SAM_SIZES,
  WEAK_IOU,
  isLocalJobId,
  isLocalModel,
  samDetails,
  samRequest,
} from "./local";
export type { LocalModelId, LocalRequest, SamDetails, SamRequest } from "./local";

// Named request and result types, for handlers that spell out their
// signature. Each is the parsed (output) side of the tool's schema.
import type { ImageRef as ImageRefSchema, LogEntry as LogEntrySchema, LogLevel as LogLevelSchema, TimecodedImage as TimecodedImageSchema } from "./schemas";
import type { CheckIssue as CheckIssueSchema, CheckIssueCode as CheckIssueCodeSchema } from "./tools/check";
import type { ExportFormat as ExportFormatSchema, ExportSettings as ExportSettingsSchema } from "./tools/export";
import type { FrameQuality as FrameQualitySchema } from "./tools/grab";
import type { TranscriptSegment as TranscriptSegmentSchema, TranscriptWord as TranscriptWordSchema } from "./tools/transcribe";
import type { FontFamily as FontFamilySchema } from "./tools/fonts";
import type { WebMediaKind as WebMediaKindSchema, WebMediaLicense as WebMediaLicenseSchema, WebMediaProvider as WebMediaProviderSchema, WebMediaResult as WebMediaResultSchema } from "./tools/web-media";
import type { MediaKind as MediaKindSchema, MediaPlatform as MediaPlatformSchema, MediaProfile as MediaProfileSchema, MediaSearchResult as MediaSearchResultSchema } from "./tools/media";
import type {
  AudioCatalogFile as AudioCatalogFileSchema,
  CatalogDownload as CatalogDownloadSchema,
  CatalogEntry as CatalogEntrySchema,
  CatalogKind as CatalogKindSchema,
  CatalogPatch as CatalogPatchSchema,
  MergedCatalogEntry as MergedCatalogEntrySchema,
  MusicCatalogEntry as MusicCatalogEntrySchema,
  PersonalCatalogFile as PersonalCatalogFileSchema,
  SfxCatalogEntry as SfxCatalogEntrySchema,
} from "./tools/audio-catalog";
import type { MemoryDocument as MemoryDocumentShape, MemoryEntry as MemoryEntrySchema } from "./tools/memory";
import type { ToolArgs, ToolOutput, ToolResult } from "./catalog";

export type LogLevel = z.output<typeof LogLevelSchema>;
export type LogEntry = z.output<typeof LogEntrySchema>;
export type TimecodedImage = z.output<typeof TimecodedImageSchema>;
export type ImageRef = z.output<typeof ImageRefSchema>;
export type CheckIssueCode = z.output<typeof CheckIssueCodeSchema>;
export type CheckIssue = z.output<typeof CheckIssueSchema>;
export type ExportFormat = z.output<typeof ExportFormatSchema>;
export type ExportSettings = z.output<typeof ExportSettingsSchema>;
export type FrameQuality = z.output<typeof FrameQualitySchema>;
export type TranscriptWord = z.output<typeof TranscriptWordSchema>;
export type TranscriptSegment = z.output<typeof TranscriptSegmentSchema>;
export type FontFamily = z.output<typeof FontFamilySchema>;
export type WebMediaKind = z.output<typeof WebMediaKindSchema>;
export type WebMediaProvider = z.output<typeof WebMediaProviderSchema>;
export type WebMediaLicense = z.output<typeof WebMediaLicenseSchema>;
export type WebMediaResult = z.output<typeof WebMediaResultSchema>;
export type AudioCatalogKind = z.output<typeof CatalogKindSchema>;
export type AudioCatalogDefaults = z.output<typeof AudioCatalogFileSchema>;
export type AudioCatalogEntry = z.output<typeof CatalogEntrySchema>;
export type AudioCatalogMusicEntry = z.output<typeof MusicCatalogEntrySchema>;
export type AudioCatalogSfxEntry = z.output<typeof SfxCatalogEntrySchema>;
export type AudioCatalogPatch = z.output<typeof CatalogPatchSchema>;
export type AudioCatalogPersonal = z.output<typeof PersonalCatalogFileSchema>;
export type AudioCatalogMerged = z.output<typeof MergedCatalogEntrySchema>;
export type AudioCatalogDownload = z.output<typeof CatalogDownloadSchema>;
export type MediaKind = z.output<typeof MediaKindSchema>;
export type MediaPlatform = z.output<typeof MediaPlatformSchema>;
export type MediaProfile = z.output<typeof MediaProfileSchema>;
export type MediaSearchResult = z.output<typeof MediaSearchResultSchema>;
export type MemoryDocument = z.output<typeof MemoryDocumentShape>;
export type MemoryEntry = z.output<typeof MemoryEntrySchema>;

export type OpenRequest = ToolArgs<"open">;
export type OpenResult = ToolResult<"open">;
export type ContextResult = ToolResult<"context">;
export type CaptureRequest = ToolArgs<"capture">;
export type CaptureResult = ToolResult<"capture">;
export type CheckRequest = ToolArgs<"check">;
export type CheckResult = ToolResult<"check">;
export type ExportRequest = ToolArgs<"export">;
export type ExportResult = ToolResult<"export">;
export type LogsRequest = ToolArgs<"logs">;
export type ScreenshotResult = ToolResult<"screenshot">;
export type ScreenshotOutput = ToolOutput<"screenshot">;
export type MediaProbeRequest = ToolArgs<"probe">;
export type MediaFrameRequest = ToolArgs<"grab">;
export type MediaFrameResult = ToolResult<"grab">;
export type MediaTranscribeRequest = ToolArgs<"transcribe">;
export type MediaTranscribeResult = ToolResult<"transcribe">;
export type MediaFilmstripRequest = ToolArgs<"filmstrip">;
export type MediaFilmstripResult = ToolResult<"filmstrip">;
export type MediaWaveformRequest = ToolArgs<"waveform">;
export type MediaWaveformResult = ToolResult<"waveform">;
export type MediaListenRequest = ToolArgs<"listen">;
export type MediaListenResult = ToolResult<"listen">;
export type GenerateRequest = ToolArgs<"generate">;
export type GenerationResult = ToolResult<"job">;
export type GenerationJob = ToolOutput<"job">;
export type GenerationEstimate = Extract<ToolResult<"generate">, { credits: number }>;
export type JobRequest = ToolArgs<"job">;
export type FontsRequest = ToolArgs<"fonts">;
export type ReportRequest = ToolArgs<"report">;
export type AnalyzeRequest = ToolArgs<"analyze">;
export type AnalyzeResult = ToolResult<"analyze">;
export type SegmentRequest = ToolArgs<"segment">;
export type ContextJob = NonNullable<ToolResult<"context">["jobs"]>[number];
