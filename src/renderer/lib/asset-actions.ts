import type { AssetFolderListing, AssetFolderRequest, AssetImportResult, AssetInventory, ArtifactEntry } from '@shared/types';
import { CHANNELS } from '@shared/protocol';
import { AppError } from '@shared/app-error';
import { docFormatOf, htmlForAsset } from '@shared/html-doc';
import { pipeline } from '@renderer/cpu';
import { projectScopeState, sameProjectScope } from '@renderer/stores/project-scope-state';

/** Allow background recovery to replace an IPC read that stopped responding. */
export const ASSET_REFRESH_RETRY_MS = 15_000;

export async function listAssets(docPath: string): Promise<AssetInventory> {
  const scope = projectScopeState.get();
  if (!scope) throw new Error('[asset:list] no active project scope');
  const result = await window.api.invoke<
    { docPath: string; expectedScope: typeof scope },
    AssetInventory
  >(CHANNELS.ASSET_LIST, { docPath, expectedScope: scope });
  if (!sameProjectScope(scope, projectScopeState.get())) {
    throw new Error('[asset:list] stale project response');
  }
  return result;
}

async function assetQuery<T>(channel: typeof CHANNELS.ASSET_COUNT | typeof CHANNELS.ASSET_FOLDER, request: { docPath: string }): Promise<T> {
  const scope = projectScopeState.get();
  if (!scope) throw new Error('Project closed');
  const result = await window.api.invoke<typeof request & { expectedScope: typeof scope }, T>(channel, { ...request, expectedScope: scope });
  if (!sameProjectScope(scope, projectScopeState.get())) throw new Error('Project changed');
  return result;
}

export function listAssetFolder(request: AssetFolderRequest): Promise<AssetFolderListing> {
  return assetQuery(CHANNELS.ASSET_FOLDER, request);
}

export function countManagedAssets(docPath: string): Promise<number> {
  return assetQuery(CHANNELS.ASSET_COUNT, { docPath });
}

export async function createAssetFolder(docPath: string, name: string, importFolder: boolean): Promise<void> {
  await pipeline.dispatch('asset.create-folder', { docPath, name, importFolder });
}

export async function importAsset(docPath: string, file: File, isCurrent: () => boolean = () => true): Promise<AssetImportResult> {
  const scope = projectScopeState.get();
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!isCurrent() || !sameProjectScope(scope, projectScopeState.get())) {
    throw new AppError('asset', 'Cancelled', 'Asset import belongs to an inactive document');
  }
  return pipeline.dispatch('asset.import', {
    docPath,
    name: file.name,
    mimeType: file.type,
    bytes,
  }) as Promise<AssetImportResult>;
}

export async function addArtifactPath(docPath: string, targetPath: string): Promise<ArtifactEntry> {
  return pipeline.dispatch('artifact.add', { docPath, targetPath }) as Promise<ArtifactEntry>;
}

export async function removeArtifactPath(docPath: string, targetPath: string): Promise<void> {
  await pipeline.dispatch('artifact.remove', { docPath, targetPath });
}

export async function openArtifactPath(docPath: string, targetPath: string, childPath = ''): Promise<void> {
  await pipeline.dispatch('shell.open-artifact-path', { docPath, targetPath, childPath });
}

export async function revealArtifactPath(docPath: string, targetPath: string, childPath = ''): Promise<void> {
  await pipeline.dispatch('shell.reveal-artifact-path', { docPath, targetPath, childPath });
}

export async function pickArtifactPath(kind: 'file' | 'directory'): Promise<string | null> {
  return window.api.invoke<{ kind: typeof kind }, string | null>(CHANNELS.DIALOG_PICK_ARTIFACT_PATH, { kind });
}

/** Reference snippet for an asset, in the host document's own syntax. */
export function markdownForAsset(
  asset: { name: string; markdownUrl: string; kind: string },
  docPath?: string,
): string {
  if (docPath && docFormatOf(docPath) === 'html') return htmlForAsset(asset);
  const label = asset.name.replace(/\.[^.]+$/, '');
  return asset.kind === 'image'
    ? `![${label}](${asset.markdownUrl})`
    : `[${label}](${asset.markdownUrl})`;
}
