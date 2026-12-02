import fs from 'fs';
import path from 'path';

export interface LoadedSkillBundle {
  version: string;
  modulesLoaded: string[];
  combinedPrompt: string;
}

const SKILLS_DIR = fs.existsSync(path.resolve(__dirname, '../skills'))
  ? path.resolve(__dirname, '../skills')
  : path.resolve(__dirname, '../../src/skills');
const SKILL_VERSION = '2.0.0';

function readMarkdownSafe(filename: string): string {
  try {
    const fullPath = path.join(SKILLS_DIR, filename);
    if (fs.existsSync(fullPath)) {
      return fs.readFileSync(fullPath, 'utf8').trim();
    }
  } catch {
    // ignore
  }
  return '';
}

/**
 * Loads the central modular FOCLI Skill dynamically according to the tenant's business segment.
 * Works identically across Gemini, OpenRouter, or any future LLM provider.
 */
export function loadSkillBundleForSegment(segment: string): LoadedSkillBundle {
  const norm = (segment || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const files = ['FOCLI_SKILL.md', 'AGENDAMENTO.md'];
  if (norm.includes('odonto') || norm.includes('clinic') || norm.includes('saude') || norm.includes('medic')) {
    files.push('CLINICA.md');
  }
  if (norm.includes('otic') || norm.includes('oculo')) {
    files.push('OPTICA.md');
  }

  const loaded: string[] = [];
  const contents: string[] = [];

  for (const f of files) {
    const md = readMarkdownSafe(f);
    if (md) {
      loaded.push(f);
      contents.push(md);
    }
  }

  return {
    version: SKILL_VERSION,
    modulesLoaded: loaded,
    combinedPrompt: contents.join('\n\n---\n\n'),
  };
}

export function listAllSkillModules(): { name: string; version: string; content: string }[] {
  const files = ['FOCLI_SKILL.md', 'AGENDAMENTO.md', 'CLINICA.md', 'OPTICA.md'];
  return files.map((name) => ({
    name,
    version: SKILL_VERSION,
    content: readMarkdownSafe(name),
  }));
}

export function updateSkillModuleContent(name: string, content: string): boolean {
  const allowed = new Set(['FOCLI_SKILL.md', 'AGENDAMENTO.md', 'CLINICA.md', 'OPTICA.md']);
  if (!allowed.has(name)) return false;
  fs.writeFileSync(path.join(SKILLS_DIR, name), content, 'utf8');
  return true;
}
