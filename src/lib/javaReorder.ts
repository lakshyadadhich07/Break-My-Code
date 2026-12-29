interface BraceScanState {
  inLineComment: boolean;
  inBlockComment: boolean;
  inString: boolean;
  inTextBlock: boolean;
  inChar: boolean;
}

function advanceScan(
  code: string,
  i: number,
  state: BraceScanState,
  onNormalChar: (ch: string, idx: number) => void
): number {
  const ch = code[i];
  const next = code[i + 1] ?? '';

  if (state.inLineComment) {
    if (ch === '\n') state.inLineComment = false;
    return i + 1;
  }
  if (state.inBlockComment) {
    if (ch === '*' && next === '/') {
      state.inBlockComment = false;
      return i + 2;
    }
    return i + 1;
  }
  if (state.inTextBlock) {
    if (ch === '"' && next === '"' && code[i + 2] === '"') {
      state.inTextBlock = false;
      return i + 3;
    }
    return i + 1;
  }
  if (state.inString) {
    if (ch === '\\') return i + 2;
    if (ch === '"') state.inString = false;
    return i + 1;
  }
  if (state.inChar) {
    if (ch === '\\') return i + 2;
    if (ch === "'") state.inChar = false;
    return i + 1;
  }

  if (ch === '/' && next === '/') {
    state.inLineComment = true;
    return i + 2;
  }
  if (ch === '/' && next === '*') {
    state.inBlockComment = true;
    return i + 2;
  }
  if (ch === '"' && next === '"' && code[i + 2] === '"') {
    state.inTextBlock = true;
    return i + 3;
  }
  if (ch === '"') {
    state.inString = true;
    return i + 1;
  }
  if (ch === "'") {
    state.inChar = true;
    return i + 1;
  }

  onNormalChar(ch, i);
  return i + 1;
}

function stripLeadingCommentsAndWhitespace(segment: string): string {
  let i = 0;
  while (i < segment.length) {
    if (/\s/.test(segment[i])) {
      i++;
      continue;
    }
    if (segment[i] === '/' && segment[i + 1] === '/') {
      const nl = segment.indexOf('\n', i);
      if (nl === -1) return '';
      i = nl + 1;
      continue;
    }
    if (segment[i] === '/' && segment[i + 1] === '*') {
      const end = segment.indexOf('*/', i + 2);
      if (end === -1) return '';
      i = end + 2;
      continue;
    }
    break;
  }
  return segment.slice(i);
}

function splitTopLevelItems(src: string): Array<{
  raw: string;
  openBraceOffset: number;
  closeBraceOffset: number;
}> {
  const items: Array<{
    raw: string;
    openBraceOffset: number;
    closeBraceOffset: number;
  }> = [];

  const state: BraceScanState = {
    inLineComment: false,
    inBlockComment: false,
    inString: false,
    inTextBlock: false,
    inChar: false,
  };

  let itemStart = 0;
  let depth = 0;
  let openBrace = -1;
  let i = 0;

  while (i < src.length) {
    let closedAt = -1;
    let semiAt = -1;

    i = advanceScan(src, i, state, (ch, idx) => {
      if (ch === '{') {
        if (depth === 0) openBrace = idx;
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0) closedAt = idx;
      } else if (ch === ';' && depth === 0) {
        semiAt = idx;
      }
    });

    if (semiAt !== -1) {
      items.push({
        raw: src.slice(itemStart, semiAt + 1),
        openBraceOffset: -1,
        closeBraceOffset: -1,
      });
      itemStart = semiAt + 1;
      openBrace = -1;
    } else if (closedAt !== -1) {
      items.push({
        raw: src.slice(itemStart, closedAt + 1),
        openBraceOffset: openBrace - itemStart,
        closeBraceOffset: closedAt - itemStart,
      });
      itemStart = closedAt + 1;
      openBrace = -1;
    }
  }

  const tail = src.slice(itemStart);
  if (tail.trim()) {
    items.push({ raw: tail, openBraceOffset: -1, closeBraceOffset: -1 });
  }

  return items;
}

function isNestedTypeHeader(header: string): boolean {
  const cleaned = stripLeadingCommentsAndWhitespace(header);
  return /\b(?:class|interface|enum|record)\s+[A-Za-z_]\w*\b/.test(cleaned);
}

function isMainMethodHeader(header: string): boolean {
  const cleaned = stripLeadingCommentsAndWhitespace(header);
  return /\bstatic\b/.test(cleaned) && /\bvoid\s+main\s*\(/.test(cleaned);
}

function reorderMainClassBody(mainRaw: string, openOffset: number, closeOffset: number): string {
  if (openOffset === -1 || closeOffset === -1 || closeOffset <= openOffset) {
    return mainRaw;
  }

  const beforeBody = mainRaw.slice(0, openOffset + 1);
  const body = mainRaw.slice(openOffset + 1, closeOffset);
  const afterBody = mainRaw.slice(closeOffset);

  const members = splitTopLevelItems(body);
  const mainMemberIdx = members.findIndex((m) => {
    const header =
      m.openBraceOffset !== -1 ? m.raw.slice(0, m.openBraceOffset) : m.raw;
    return m.openBraceOffset !== -1 && isMainMethodHeader(header);
  });

  if (mainMemberIdx === -1) return mainRaw;

  const firstNestedIdx = members.findIndex((m) => {
    const header =
      m.openBraceOffset !== -1 ? m.raw.slice(0, m.openBraceOffset) : m.raw;
    return m.openBraceOffset !== -1 && isNestedTypeHeader(header);
  });

  if (firstNestedIdx === -1 || mainMemberIdx < firstNestedIdx) {
    return mainRaw;
  }

  const nestedTypes: string[] = [];
  const otherMembers: string[] = [];
  let mainMemberStr = '';

  members.forEach((m, idx) => {
    if (idx === mainMemberIdx) {
      mainMemberStr = m.raw;
      return;
    }
    const header =
      m.openBraceOffset !== -1 ? m.raw.slice(0, m.openBraceOffset) : m.raw;
    if (m.openBraceOffset !== -1 && isNestedTypeHeader(header)) {
      nestedTypes.push(m.raw);
    } else {
      otherMembers.push(m.raw);
    }
  });

  // Put main() first inside Main, preserve exact relative order of static fields/methods,
  // and place every nested class/interface/enum/record after main().
  const reorderedBody = `\n${mainMemberStr.trim()}\n${otherMembers.join('\n')}\n${nestedTypes.join('\n')}\n`;
  return `${beforeBody}${reorderedBody}${afterBody}`;
}

/**
 * Safely reorders a single-file Java program so:
 * 1) package and imports stay first,
 * 2) class Main is the first top-level class in the file, and
 * 3) inside Main, main() precedes every nested class.
 * Behavior and static initialization order among fields/initializers are preserved.
 */
export function reorderJavaForSingleFileRunner(code: string): string {
  const items = splitTopLevelItems(code);
  if (items.length === 0) return code;

  const preamble: string[] = [];
  const classes: Array<{
    raw: string;
    isMain: boolean;
    openBraceOffset: number;
    closeBraceOffset: number;
  }> = [];
  const trailing: string[] = [];

  for (const item of items) {
    if (item.openBraceOffset === -1) {
      const cleaned = stripLeadingCommentsAndWhitespace(item.raw).trim();
      if (/^(?:package|import)\s+/.test(cleaned)) {
        preamble.push(item.raw.trim());
      } else if (cleaned) {
        trailing.push(item.raw);
      }
      continue;
    }

    const header = stripLeadingCommentsAndWhitespace(
      item.raw.slice(0, item.openBraceOffset)
    );
    const isMain = /\b(?:class|record)\s+Main\b/.test(header);
    classes.push({
      raw: item.raw,
      isMain,
      openBraceOffset: item.openBraceOffset,
      closeBraceOffset: item.closeBraceOffset,
    });
  }

  const mainIdx = classes.findIndex((c) => c.isMain);
  if (mainIdx === -1) return code;

  const mainItem = classes[mainIdx];
  const updatedMain = reorderMainClassBody(
    mainItem.raw,
    mainItem.openBraceOffset,
    mainItem.closeBraceOffset
  );

  const needsTopReorder = mainIdx !== 0;
  const needsBodyReorder = updatedMain !== mainItem.raw;

  if (!needsTopReorder && !needsBodyReorder) {
    return code;
  }

  const orderedClasses = [
    updatedMain.trim(),
    ...classes.filter((_, idx) => idx !== mainIdx).map((c) => c.raw.trim()),
  ];

  return [
    ...preamble,
    ...orderedClasses,
    ...trailing.map((t) => t.trim()).filter(Boolean),
  ]
    .filter(Boolean)
    .join('\n\n')
    .concat('\n');
}
