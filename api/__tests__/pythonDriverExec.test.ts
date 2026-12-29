import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { extractMethodSignature } from '../../src/lib/codeStyle.ts';
import { buildPythonLeetCodeDriver } from '../../src/lib/driverGenerator.ts';
import { DEMO_MAX_PAIR_SUM_PLAN } from '../../src/lib/types.ts';

function runPython(code: string, stdin: string): string {
  const res = spawnSync('python', ['-c', code], {
    input: stdin,
    encoding: 'utf8',
    timeout: 5000,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`Python exited ${res.status}: ${res.stderr}`);
  }
  return res.stdout.trim();
}

describe('Python LeetCode driver real execution', () => {
  it('executes standard class Solution on both JSON args and Codeforces n+array stdin', () => {
    const code = `class Solution:
    def maxPair(self, nums: List[int]) -> int:
        nums.sort()
        return nums[-1] + nums[-2]
`;
    const sig = extractMethodSignature(code, 'python')!;
    const driver = buildPythonLeetCodeDriver(code, sig);
    expect(driver.supported).toBe(true);

    expect(runPython(driver.wrappedCode, '[1, 5, 3, 2]')).toBe('8');
    expect(runPython(driver.wrappedCode, '4\n1 5 3 2')).toBe('8');
  });

  it('executes void in-place mutation method and prints mutated list', () => {
    const code = `class Solution:
    def sortColors(self, nums: List[int]) -> None:
        nums.sort()
`;
    const sig = extractMethodSignature(code, 'python')!;
    const driver = buildPythonLeetCodeDriver(code, sig);
    expect(driver.supported).toBe(true);

    expect(runPython(driver.wrappedCode, '[2,0,2,1,1,0]')).toBe('[0,0,1,1,2,2]');
  });

  it('serializes and deserializes ListNode and TreeNode cleanly', () => {
    const listCode = `class Solution:
    def reverseList(self, head: Optional[ListNode]) -> Optional[ListNode]:
        prev = None
        cur = head
        while cur:
            nxt = cur.next
            cur.next = prev
            prev = cur
            cur = nxt
        return prev
`;
    const listSig = extractMethodSignature(listCode, 'python')!;
    const listDriver = buildPythonLeetCodeDriver(listCode, listSig);
    expect(runPython(listDriver.wrappedCode, '[1,2,3,4]')).toBe('[4,3,2,1]');

    const treeCode = `class Solution:
    def invertTree(self, root: Optional[TreeNode]) -> Optional[TreeNode]:
        if not root:
            return None
        root.left, root.right = self.invertTree(root.right), self.invertTree(root.left)
        return root
`;
    const treeSig = extractMethodSignature(treeCode, 'python')!;
    const treeDriver = buildPythonLeetCodeDriver(treeCode, treeSig);
    expect(runPython(treeDriver.wrappedCode, '[4,2,7,1,3,6,9]')).toBe('[4,7,2,9,6,3,1]');
  });

  it('canonicalizes any-order list outputs identically', () => {
    const codeA = `class Solution:
    def groupAnagrams(self, strs: List[str]) -> List[List[str]]:
        return [["bat"], ["nat", "tan"], ["ate", "eat", "tea"]]
`;
    const codeB = `class Solution:
    def groupAnagrams(self, strs: List[str]) -> List[List[str]]:
        return [["tea", "eat", "ate"], ["tan", "nat"], ["bat"]]
`;
    const sigA = extractMethodSignature(codeA, 'python', 'Return in any order')!;
    const sigB = extractMethodSignature(codeB, 'python', 'Return in any order')!;
    const outA = runPython(buildPythonLeetCodeDriver(codeA, sigA).wrappedCode, '["eat"]');
    const outB = runPython(buildPythonLeetCodeDriver(codeB, sigB).wrappedCode, '["eat"]');
    expect(outA).toBe(outB);
  });

  it('executes generator and validator code cleanly in Python', () => {
    const harness = `
${DEMO_MAX_PAIR_SUM_PLAN.generatorCode}
${DEMO_MAX_PAIR_SUM_PLAN.validatorCode}
s = generate(101, 5, "min")
ok, reason = validate(s)
print(ok, s.replace("\\n", "|"))
`;
    const out = runPython(harness, '');
    expect(out.startsWith('True 1|')).toBe(true);
  });
});
