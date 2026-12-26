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
const SKILL_VERSION = '2.1.0';

const ALL_SKILL_FILES = [
  'FOCLI_SKILL.md',
  'AGENDAMENTO.md',
  'CLINICA.md',
  'OPTICA.md',
  'MECANICA.md',
  'ESTETICA.md',
  'IMOBILIARIA.md',
  'SERVICOS.md',
] as const;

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
 * Works identically across Gemini, OpenRouter, CoArena, or any future LLM provider.
 */
export function loadSkillBundleForSegment(segment: string): LoadedSkillBundle {
  const norm = (segment || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const files: string[] = ['FOCLI_SKILL.md', 'AGENDAMENTO.md'];
  let matchedDomain = false;

  if (norm.includes('estetic') || norm.includes('salao') || norm.includes('belez') || norm.includes('harmoniz')) {
    files.push('ESTETICA.md');
    matchedDomain = true;
  }
  if (norm.includes('odonto') || norm.includes('clinic') || norm.includes('saude') || norm.includes('medic')) {
    if (!files.includes('ESTETICA.md') || norm.includes('odonto')) {
      files.push('CLINICA.md');
      matchedDomain = true;
    }
  }
  if (norm.includes('otic') || norm.includes('oculo')) {
    files.push('OPTICA.md');
    matchedDomain = true;
  }
  if (norm.includes('mecan') || norm.includes('oficina') || norm.includes('auto')) {
    files.push('MECANICA.md');
    matchedDomain = true;
  }
  if (norm.includes('imob') || norm.includes('corretor') || norm.includes('imove')) {
    files.push('IMOBILIARIA.md');
    matchedDomain = true;
  }
  if (!matchedDomain || norm.includes('direito') || norm.includes('advoc') || norm.includes('consultor') || norm.includes('b2b') || norm.includes('servico')) {
    files.push('SERVICOS.md');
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
  return ALL_SKILL_FILES.map((name) => ({
    name,
    version: SKILL_VERSION,
    content: readMarkdownSafe(name),
  }));
}

export function updateSkillModuleContent(name: string, content: string): boolean {
  const allowed = new Set<string>(ALL_SKILL_FILES);
  if (!allowed.has(name)) return false;
  fs.writeFileSync(path.join(SKILLS_DIR, name), content, 'utf8');
  return true;
}
