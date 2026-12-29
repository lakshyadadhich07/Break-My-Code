export interface ShrinkStep {
  step: number;
  stdin: string;
  description: string;
}

export interface ShrinkOptions {
  /** Must return true only if candidate input passes the generated Python validator. */
  validate: (candidateStdin: string) => Promise<boolean>;
  /** Must return true only if candidate fails in the same error category. */
  isSameFailure: (candidateStdin: string) => Promise<boolean>;
  onStep?: (step: ShrinkStep) => void;
  signal?: AbortSignal;
  /** Maximum number of candidate evaluations (validator+failure attempts). Default 40. */
  maxRuns?: number;
}

function tryShrinkJsonInput(current: string): Array<{ next: string; desc: string }> {
  const lines = current.split('\n');
  const candidates: Array<{ next: string; desc: string }> = [];

  for (let li = 0; li < lines.length; li++) {
    const trimmed = lines[li].trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }

    if (Array.isArray(parsed) && parsed.length > 0) {
      if (parsed.length > 1) {
        const half = Math.max(1, Math.floor(parsed.length / 2));
        const slices = [
          parsed.slice(0, parsed.length - half),
          parsed.slice(half),
          parsed.slice(0, Math.max(1, parsed.length - 1)),
        ];
        for (const s of slices) {
          const nextLines = [...lines];
          nextLines[li] = JSON.stringify(s);
          candidates.push({
            next: nextLines.join('\n'),
            desc: `Shrank JSON list on line ${li + 1} to ${s.length} items`,
          });
        }
      }
      // Also shrink integer values inside JSON array
      for (let i = 0; i < Math.min(parsed.length, 16); i++) {
        const val = parsed[i];
        if (typeof val === 'number' && Number.isInteger(val) && val !== 0 && val !== 1) {
          for (const target of [0, 1, Math.trunc(val / 2)]) {
            if (target === val) continue;
            const copy = [...parsed];
            copy[i] = target;
            const nextLines = [...lines];
            nextLines[li] = JSON.stringify(copy);
            candidates.push({
              next: nextLines.join('\n'),
              desc: `Reduced JSON element [${i}] to ${target}`,
            });
          }
        }
      }
    } else if (typeof parsed === 'number' && Number.isInteger(parsed) && parsed !== 0 && parsed !== 1) {
      for (const target of [0, 1, Math.trunc(parsed / 2)]) {
        if (target === parsed) continue;
        const nextLines = [...lines];
        nextLines[li] = String(target);
        candidates.push({
          next: nextLines.join('\n'),
          desc: `Reduced scalar on line ${li + 1} to ${target}`,
        });
      }
    } else if (typeof parsed === 'string' && parsed.length > 1) {
      const nextStr = parsed.slice(0, Math.max(1, Math.floor(parsed.length / 2)));
      const nextLines = [...lines];
      nextLines[li] = JSON.stringify(nextStr);
      candidates.push({
        next: nextLines.join('\n'),
        desc: `Shortened string on line ${li + 1} to ${nextStr.length} chars`,
      });
    }
  }

  return candidates;
}

function generateGenericTextCandidates(current: string): Array<{ next: string; desc: string }> {
  const candidates: Array<{ next: string; desc: string }> = [
    ...tryShrinkJsonInput(current),
  ];

  const lines = current.replace(/\r\n/g, '\n').split('\n');

  // 1. Try removing chunks of lines (and decrementing leading count line if first line is an integer)
  if (lines.length > 1) {
    const firstInt = /^-?\d+$/.test(lines[0].trim()) ? Number(lines[0].trim()) : null;
    let chunk = Math.max(1, Math.floor(lines.length / 2));
    while (chunk >= 1) {
      for (let start = 0; start + chunk <= lines.length; start += chunk) {
        if (lines.length - chunk < 1) break;
        const reduced = [...lines.slice(0, start), ...lines.slice(start + chunk)];
        candidates.push({
          next: reduced.join('\n'),
          desc: `Removed ${chunk} line(s)`,
        });
        if (start > 0 && firstInt !== null && firstInt >= chunk) {
          const withCount = [...reduced];
          withCount[0] = String(firstInt - chunk);
          candidates.push({
            next: withCount.join('\n'),
            desc: `Removed ${chunk} line(s) and updated count to ${firstInt - chunk}`,
          });
        }
      }
      if (chunk === 1) break;
      chunk = Math.floor(chunk / 2);
    }
  }

  // 2. Try removing tokens on multi-token lines (with optional preceding count token decrement)
  for (let li = 0; li < lines.length; li++) {
    const tokens = lines[li].trim().split(/\s+/).filter(Boolean);
    if (tokens.length <= 1) continue;

    const prevLineCount =
      li > 0 && /^-?\d+$/.test(lines[li - 1].trim())
        ? Number(lines[li - 1].trim())
        : null;
    const sameLineLeadCount = /^-?\d+$/.test(tokens[0]) && Number(tokens[0]) === tokens.length - 1;

    let chunk = Math.max(1, Math.floor(tokens.length / 2));
    while (chunk >= 1) {
      for (let start = 0; start + chunk <= tokens.length; start += chunk) {
        if (tokens.length - chunk < 1) break;
        const nextToks = [...tokens.slice(0, start), ...tokens.slice(start + chunk)];

        // Variant A: plain token removal
        const copyA = [...lines];
        copyA[li] = nextToks.join(' ');
        candidates.push({
          next: copyA.join('\n'),
          desc: `Removed ${chunk} token(s) on line ${li + 1}`,
        });

        // Variant B: update previous single-int count line if matching
        if (prevLineCount !== null && prevLineCount === tokens.length) {
          const copyB = [...lines];
          copyB[li - 1] = String(nextToks.length);
          copyB[li] = nextToks.join(' ');
          candidates.push({
            next: copyB.join('\n'),
            desc: `Shrank sequence on line ${li + 1} to ${nextToks.length} items`,
          });
        }

        // Variant C: update inline count token at start of line if matching
        if (sameLineLeadCount && start > 0) {
          const copyC = [...lines];
          const updated = [...nextToks];
          updated[0] = String(nextToks.length - 1);
          copyC[li] = updated.join(' ');
          candidates.push({
            next: copyC.join('\n'),
            desc: `Shrank inline list on line ${li + 1} to ${nextToks.length - 1} items`,
          });
        }
      }
      if (chunk === 1) break;
      chunk = Math.floor(chunk / 2);
    }
  }

  // 3. Try reducing individual numeric tokens toward 0 / 1 / half, and shortening string tokens
  for (let li = 0; li < lines.length; li++) {
    const tokens = lines[li].trim().split(/\s+/).filter(Boolean);
    for (let ti = 0; ti < Math.min(tokens.length, 24); ti++) {
      const tok = tokens[ti];
      if (/^-?\d+$/.test(tok)) {
        const val = Number(tok);
        if (val === 0 || val === 1) continue;
        for (const target of [0, 1, Math.trunc(val / 2)]) {
          if (target === val) continue;
          const nextToks = [...tokens];
          nextToks[ti] = String(target);
          const nextLines = [...lines];
          nextLines[li] = nextToks.join(' ');
          candidates.push({
            next: nextLines.join('\n'),
            desc: `Reduced integer to ${target}`,
          });
        }
      } else if (tok.length > 1 && !tok.startsWith('[') && !tok.startsWith('{')) {
        const shortened = tok.slice(0, Math.max(1, Math.floor(tok.length / 2)));
        const nextToks = [...tokens];
        nextToks[ti] = shortened;
        const nextLines = [...lines];
        nextLines[li] = nextToks.join(' ');
        candidates.push({
          next: nextLines.join('\n'),
          desc: `Shortened string token to ${shortened.length} chars`,
        });
      }
    }
  }

  return candidates;
}

export async function shrinkFailingInput(
  initialStdin: string,
  options: ShrinkOptions
): Promise<{
  smallestStdin: string;
  steps: ShrinkStep[];
  runsUsed: number;
  cancelled?: boolean;
}> {
  const maxRuns = Math.max(1, options.maxRuns ?? 40);
  const steps: ShrinkStep[] = [
    { step: 0, stdin: initialStdin, description: 'Initial failing input' },
  ];
  options.onStep?.(steps[0]);

  if (options.signal?.aborted) {
    return { smallestStdin: initialStdin, steps, runsUsed: 0, cancelled: true };
  }

  let currentStdin = initialStdin;
  let stepNum = 1;
  let runsUsed = 0;
  const rejectedCache = new Set<string>([initialStdin]);

  while (runsUsed < maxRuns) {
    if (options.signal?.aborted) {
      return { smallestStdin: currentStdin, steps, runsUsed, cancelled: true };
    }

    const candidates = generateGenericTextCandidates(currentStdin);
    let improved = false;

    for (const cand of candidates) {
      if (runsUsed >= maxRuns) break;
      if (options.signal?.aborted) {
        return { smallestStdin: currentStdin, steps, runsUsed, cancelled: true };
      }
      if (cand.next === currentStdin || rejectedCache.has(cand.next)) {
        continue;
      }

      runsUsed++;
      const isValid = await options.validate(cand.next);
      if (options.signal?.aborted) {
        return { smallestStdin: currentStdin, steps, runsUsed, cancelled: true };
      }
      if (!isValid) {
        rejectedCache.add(cand.next);
        continue;
      }

      const failsSameWay = await options.isSameFailure(cand.next);
      if (options.signal?.aborted) {
        return { smallestStdin: currentStdin, steps, runsUsed, cancelled: true };
      }
      if (!failsSameWay) {
        rejectedCache.add(cand.next);
        continue;
      }

      currentStdin = cand.next;
      const step: ShrinkStep = {
        step: stepNum++,
        stdin: cand.next,
        description: cand.desc,
      };
      steps.push(step);
      options.onStep?.(step);
      improved = true;
      break;
    }

    if (!improved) {
      break;
    }
  }

  return {
    smallestStdin: currentStdin,
    steps,
    runsUsed,
    cancelled: options.signal?.aborted,
  };
}
