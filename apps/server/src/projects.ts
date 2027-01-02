// ProjectService: the project folder is the source of truth (plan §2.1, §4).
import { chmodSync, copyFileSync, cpSync, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { ASPECTS, AssetsFileSchema, DIRS, FILES, PROJECT_TREE, ProjectSchema, TRASH_DIR, type Asset, type AssetKind, type AssetsFile, type Project } from '@aiclip/core';
import { seedDir } from './env';
import { hashFile, newId, nowIso, projectPath, readJson, toRel, writeFileAtomic, writeJsonVersioned } from './fsutil';
import { probe } from './media';
import { loadSettings, saveSettings } from './settings';

export interface ProjectHandle {
  id: string;
  root: string;
}

export interface CreateProjectInput {
  title: string;
  aspect?: Project['aspect'];
  targetDuration?: number;
  stylePreset?: Project['stylePreset'];
  platform?: string;
  directorNote?: string;
  budgetLimit?: number;
  script?: string;
  fps?: number;
  root?: string;
}

const sanitize = (s: string) => s.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 60) || '未命名项目';

/** File names that mark an audio file as a voice recording. */
export const VOICE_NAME = /口播|录音|人声|配音|旁白|解说|讲解|念稿|AI口播|voice|narrat|vocal|\bvo\b|[_\- ]vo[_\- .]|record|\brec\b|rec[_\- ]?\d/i;

export class ProjectService {
  private byId = new Map<string, string>();

  projectsRoot(): string {
    return loadSettings().projectsRoot;
  }

  /** Scan the projects root and the recent list for folders holding a project.json. */
  scan(): { project: Project; root: string }[] {
    const s = loadSettings();
    const roots = new Set<string>();
    if (existsSync(s.projectsRoot)) for (const d of readdirSync(s.projectsRoot)) roots.add(join(s.projectsRoot, d));
    for (const r of s.recentProjects) roots.add(r);
    const out: { project: Project; root: string }[] = [];
    for (const root of roots) {
      const f = join(root, FILES.project);
      if (!existsSync(f)) continue;
      try {
        const project = readJson(f, ProjectSchema);
        this.byId.set(project.id, root);
        out.push({ project, root });
      } catch {
        /* skip unreadable */
      }
    }
    return out.sort((a, b) => b.project.updatedAt.localeCompare(a.project.updatedAt));
  }

  get(id: string): ProjectHandle {
    if (!this.byId.has(id)) this.scan();
    const root = this.byId.get(id);
    if (!root) throw Object.assign(new Error(`project not found: ${id}`), { statusCode: 404 });
    return { id, root };
  }

  /** Open an existing project folder from anywhere (e.g. copied from another machine). */
  open(root: string): ProjectHandle {
    const project = readJson(join(root, FILES.project), ProjectSchema);
    this.ensureTree(root);
    this.byId.set(project.id, root);
    const s = loadSettings();
    s.recentProjects = [root, ...s.recentProjects.filter((r) => r !== root)].slice(0, 30);
    saveSettings(s);
    return { id: project.id, root };
  }

  /**
   * Portability check (slice 7): raw files are part of the folder; derived files (proxies, thumbnails,
   * waveforms) and .aiclip/ may be missing after a copy or sync and can be rebuilt.
   */
  health(h: ProjectHandle): { missingRaw: string[]; missingDerived: string[]; stateDb: boolean } {
    const assets = this.assets(h).assets;
    const gone = (rel?: string) => Boolean(rel) && !existsSync(join(h.root, rel!));
    return {
      missingRaw: assets.filter((a) => !existsSync(join(h.root, a.path))).map((a) => a.id),
      missingDerived: assets.filter((a) => existsSync(join(h.root, a.path)) && (gone(a.proxyPath) || gone(a.posterPath) || gone(a.peaksPath) || gone(a.filmstripPath))).map((a) => a.id),
      stateDb: existsSync(join(h.root, FILES.stateDb)),
    };
  }

  /** Copy the project without anything that can be rebuilt (for moving it to another machine). */
  exportPortable(h: ProjectHandle, destParent: string): string {
    const name = basename(h.root);
    const dest = join(destParent, name);
    if (existsSync(dest)) throw Object.assign(new Error(`目标已存在：${dest}`), { statusCode: 409 });
    const skip = [DIRS.state, DIRS.temp, `${DIRS.aroll}/proxies`, `${DIRS.motion}/remotion/node_modules`, `${DIRS.motion}/renders`].map((d) => join(h.root, d));
    cpSync(h.root, dest, { recursive: true, filter: (src) => !skip.some((x) => src === x || src.startsWith(x + '\\') || src.startsWith(x + '/')) });
    return dest;
  }

  create(input: CreateProjectInput): ProjectHandle {
    const base = input.root ?? this.projectsRoot();
    mkdirSync(base, { recursive: true });
    let name = sanitize(input.title);
    let root = join(base, name);
    for (let i = 2; existsSync(root); i++) root = join(base, `${name} (${i})`);
    const aspect = input.aspect ?? '16:9';
    const { width, height } = ASPECTS[aspect];
    const now = nowIso();
    const project = ProjectSchema.parse({
      id: newId('proj'),
      title: input.title.trim() || '未命名项目',
      aspect,
      fps: input.fps ?? loadSettings().defaults.fps,
      resolution: `${width}x${height}`,
      targetDuration: input.targetDuration,
      stylePreset: input.stylePreset,
      platform: input.platform ?? '',
      directorNote: input.directorNote ?? '',
      budgetLimit: input.budgetLimit ?? 20,
      createdAt: now,
      updatedAt: now,
    });
    this.ensureTree(root);
    writeJsonVersioned(root, FILES.project, ProjectSchema, project);
    writeJsonVersioned(root, FILES.assets, AssetsFileSchema, { assets: [] });
    const seedAgents = join(seedDir(), 'AGENTS.md');
    if (existsSync(seedAgents)) copyFileSync(seedAgents, join(root, FILES.agents));
    writeFileSync(join(root, FILES.script), input.script?.trim() ? `${input.script.trim()}\n` : '# 文案与逐字稿\n\n（在这里写口播文案；想到画面时，写在那句话下面的括号里。）\n');
    writeFileSync(join(root, FILES.refsMd), '# 参考资料\n\n| 文件 | 来源 | 片段 | 借鉴 | 避免 | 对应镜头 |\n|---|---|---|---|---|---|\n');
    this.seedMotionProject(root);
    writeFileSync(join(root, '.gitignore'), '.aiclip/\n08-临时文件与缓存/\n02-口播素材/proxies/\n06-动效工程/remotion/node_modules/\n');
    this.byId.set(project.id, root);
    return { id: project.id, root };
  }

  ensureTree(root: string) {
    for (const d of PROJECT_TREE) mkdirSync(join(root, d), { recursive: true });
  }

  /** Copy the effect library and Remotion skeleton into the project (never overwrites existing files). */
  seedMotionProject(root: string) {
    const src = join(seedDir(), 'remotion');
    if (existsSync(src)) cpSync(src, join(root, DIRS.motion, 'remotion'), { recursive: true, force: false, errorOnExist: false });
    // approved effects from the cross-project library
    void import('./workflows/library').then((m) => m.seedLibraryInto(root));
  }

  read(h: ProjectHandle): Project {
    return readJson(join(h.root, FILES.project), ProjectSchema);
  }

  update(h: ProjectHandle, patch: (p: Project) => Project | void): Project {
    const cur = this.read(h);
    const draft = structuredClone(cur);
    const next = patch(draft) ?? draft;
    next.updatedAt = nowIso();
    return writeJsonVersioned(h.root, FILES.project, ProjectSchema, next);
  }

  assets(h: ProjectHandle): AssetsFile {
    const f = join(h.root, FILES.assets);
    return existsSync(f) ? readJson(f, AssetsFileSchema) : { assets: [] };
  }

  saveAssets(h: ProjectHandle, a: AssetsFile) {
    writeJsonVersioned(h.root, FILES.assets, AssetsFileSchema, a);
  }

  updateAsset(h: ProjectHandle, id: string, patch: (a: Asset) => void) {
    const file = this.assets(h);
    const a = file.assets.find((x) => x.id === id);
    if (!a) throw new Error(`asset not found: ${id}`);
    patch(a);
    this.saveAssets(h, file);
  }

  /**
   * Take an asset out of the project. The stored copy is moved to the project's recycle folder (with a
   * small record of what it was), never deleted; derived files (proxy, poster, strip, peaks) are removed
   * because ingest can rebuild them. Callers check first that no timeline, shot or music cue uses it.
   */
  removeAsset(h: ProjectHandle, id: string): { asset: Asset; trashedTo: string | null } {
    const file = this.assets(h);
    const asset = file.assets.find((x) => x.id === id);
    if (!asset) throw Object.assign(new Error(`素材不存在：${id}`), { statusCode: 404 });
    let trashedTo: string | null = null;
    const src = this.abs(h, asset.path);
    // another asset entry may share the stored file (same content imported under two roles)
    const shared = file.assets.some((x) => x.id !== id && x.path === asset.path);
    if (existsSync(src) && !shared) {
      const dir = join(h.root, TRASH_DIR);
      mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const dest = join(dir, `${stamp}_${basename(asset.path)}`);
      chmodSync(src, 0o644);
      renameSync(src, dest);
      chmodSync(dest, 0o444);
      writeFileSync(`${dest}.asset.json`, JSON.stringify({ deletedAt: nowIso(), asset }, null, 2));
      trashedTo = toRel(h.root, dest);
    }
    for (const rel of [asset.proxyPath, asset.posterPath, asset.filmstripPath, asset.peaksPath]) {
      if (!rel || file.assets.some((x) => x.id !== id && [x.proxyPath, x.posterPath, x.filmstripPath, x.peaksPath].includes(rel))) continue;
      const p = this.abs(h, rel);
      if (existsSync(p)) unlinkSync(p);
    }
    file.assets = file.assets.filter((x) => x.id !== id);
    this.saveAssets(h, file);
    return { asset, trashedTo };
  }

  static folderFor(kind: AssetKind, ext: string): string {
    const img = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'].includes(ext);
    switch (kind) {
      case 'aroll':
        return `${DIRS.aroll}/raw`;
      case 'broll':
        return `${DIRS.visuals}/broll`;
      case 'image':
        return `${DIRS.visuals}/images`;
      case 'screenshot':
        return `${DIRS.visuals}/screenshots`;
      case 'generated':
        return `${DIRS.visuals}/generated`;
      case 'bgm':
        return `${DIRS.audio}/bgm`;
      case 'sfx':
        return `${DIRS.audio}/sfx`;
      case 'ref':
        return img ? `${DIRS.refs}/stills` : `${DIRS.refs}/clips`;
    }
  }

  static guessKind(name: string): AssetKind {
    const ext = extname(name).toLowerCase();
    // voice recordings are A-roll ("口播"), other audio is music
    if (['.mp3', '.wav', '.m4a', '.flac', '.aac', '.ogg', '.amr', '.opus'].includes(ext)) return VOICE_NAME.test(name) || ext === '.amr' ? 'aroll' : 'bgm';
    if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'].includes(ext)) return 'image';
    return 'aroll';
  }

  /**
   * Import a file (copied from a local path or streamed from an upload) into the project.
   * The stored copy is hashed and made read-only. Re-importing identical content returns the existing asset.
   */
  async importAsset(h: ProjectHandle, kind: AssetKind, originalName: string, src: { path: string } | { stream: Readable }): Promise<{ asset: Asset; duplicate: boolean }> {
    const ext = extname(originalName).toLowerCase();
    const folder = ProjectService.folderFor(kind, ext);
    const dir = join(h.root, folder);
    mkdirSync(dir, { recursive: true });
    const tmp = join(h.root, DIRS.temp, `import_${Date.now()}_${Math.random().toString(36).slice(2)}${ext}`);
    mkdirSync(join(h.root, DIRS.temp), { recursive: true });
    if ('path' in src) copyFileSync(src.path, tmp);
    else await pipeline(src.stream, createWriteStream(tmp));
    const hash = await hashFile(tmp);
    const file = this.assets(h);
    const dup = file.assets.find((a) => a.hash === hash && a.kind === kind);
    if (dup) {
      unlinkSync(tmp);
      return { asset: dup, duplicate: true };
    }
    const stem = sanitize(basename(originalName, extname(originalName)));
    let dest = join(dir, `${stem}${ext}`);
    for (let i = 2; existsSync(dest); i++) dest = join(dir, `${stem}_${i}${ext}`);
    renameSync(tmp, dest);
    chmodSync(dest, 0o444); // raw material is read-only
    const isMedia = !['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'].includes(ext);
    const pr = await probe(dest).catch(() => ({ duration: 0, hasVideo: !isMedia, hasAudio: false }));
    const asset: Asset = {
      id: newId(kind === 'aroll' ? 'raw' : kind),
      kind,
      path: toRel(h.root, dest),
      originalName,
      hash,
      size: statSync(dest).size,
      probe: pr,
      tags: [],
      description: '',
      source: 'path' in src ? 'local' : 'upload',
      license: '',
      importedAt: nowIso(),
      order: file.assets.filter((a) => a.kind === kind).length,
    };
    file.assets.push(asset);
    this.saveAssets(h, file);
    return { asset, duplicate: false };
  }

  abs(h: ProjectHandle, rel: string): string {
    return projectPath(h.root, rel);
  }

  readText(h: ProjectHandle, rel: string): string {
    const p = this.abs(h, rel);
    return existsSync(p) ? readFileSync(p, 'utf8') : '';
  }

  /** Text files are versioned too: the previous content goes to .aiclip/versions/<rel>/<timestamp>. */
  writeText(h: ProjectHandle, rel: string, text: string) {
    const abs = this.abs(h, rel);
    if (existsSync(abs)) {
      const old = readFileSync(abs, 'utf8');
      if (old === text) return;
      const dir = join(h.root, DIRS.state, 'versions', rel.replace(/[\\/]/g, '__'));
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${new Date().toISOString().replace(/[:.]/g, '-')}${extname(rel)}`), old);
    }
    writeFileAtomic(abs, text);
  }

  textVersions(h: ProjectHandle, rel: string): string[] {
    const dir = join(h.root, DIRS.state, 'versions', rel.replace(/[\\/]/g, '__'));
    return existsSync(dir) ? readdirSync(dir).sort() : [];
  }
}
