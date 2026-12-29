import { describe, expect, it } from 'vitest';
import {
  detectCodeStyle,
  extractMethodSignature,
} from '../codeStyle';
import {
  buildLeetCodeDriver,
  buildPythonLeetCodeDriver,
} from '../driverGenerator';

describe('codeStyle detection', () => {
  it('detects Codeforces vs LeetCode styles across languages', () => {
    expect(
      detectCodeStyle('import sys\nn = int(sys.stdin.read())\nprint(n)', 'python')
    ).toBe('codeforces');
    expect(
      detectCodeStyle(
        'class Solution:\n    def twoSum(self, nums: List[int], target: int) -> List[int]:\n        return [0, 1]',
        'python'
      )
    ).toBe('leetcode');

    expect(
      detectCodeStyle(
        'class Solution {\npublic:\n  vector<int> twoSum(vector<int>& nums, int target) {}\n};',
        'cpp'
      )
    ).toBe('leetcode');
    expect(
      detectCodeStyle('#include <iostream>\nint main() { int x; std::cin >> x; }', 'cpp')
    ).toBe('codeforces');

    expect(
      detectCodeStyle('class Solution {\n  public int solve(int[] a) { return 0; }\n}', 'java')
    ).toBe('leetcode');
    expect(
      detectCodeStyle('public class Main {\n  public static void main(String[] args) {}\n}', 'java')
    ).toBe('codeforces');

    expect(
      detectCodeStyle('var twoSum = function(nums, target) { return []; };', 'javascript')
    ).toBe('leetcode');
    expect(
      detectCodeStyle("const fs = require('fs'); const s = fs.readFileSync(0, 'utf8');", 'javascript')
    ).toBe('codeforces');
  });
});

describe('extractMethodSignature and Python LeetCode driver', () => {
  it('extracts class Solution, void in-place, ListNode, TreeNode, and anyOrder', () => {
    const voidSig = extractMethodSignature(
      'class Solution:\n    def sortColors(self, nums: List[int]) -> None:\n        nums.sort()',
      'python'
    );
    expect(voidSig).not.toBeNull();
    expect(voidSig?.className).toBe('Solution');
    expect(voidSig?.returnType).toBe('void');
    expect(voidSig?.inPlaceParamIndex).toBe(0);

    const anyOrderSig = extractMethodSignature(
      'class Solution:\n    def groupAnagrams(self, strs: List[str]) -> List[List[str]]:\n        return []',
      'python',
      'Return the answer in any order.'
    );
    expect(anyOrderSig?.anyOrder).toBe(true);
    expect(anyOrderSig?.returnType).toBe('list[list[str]]');
    expect(anyOrderSig?.unsupportedTypes).toEqual([]);

    const treeSig = extractMethodSignature(
      'def invertTree(root: Optional[TreeNode]) -> Optional[TreeNode]:\n    return root',
      'python'
    );
    expect(treeSig?.className).toBeNull();
    expect(treeSig?.params[0].type).toBe('TreeNode');
    expect(treeSig?.returnType).toBe('TreeNode');
  });

  it('flags unsupported types and refuses driver generation instead of guessing', () => {
    const sig = extractMethodSignature(
      'class Solution:\n    def cloneGraph(self, node: Optional[Node]) -> Optional[Node]:\n        return node',
      'python'
    );
    expect(sig).not.toBeNull();
    expect(sig!.unsupportedTypes.length).toBeGreaterThan(0);

    const driver = buildPythonLeetCodeDriver('class Solution:\n pass', sig!);
    expect(driver.supported).toBe(false);
    expect(driver.unsupportedReason).toContain('Unsupported');
  });

  it('builds runnable Python driver supporting ListNode, TreeNode, in-place void, and canonical output', () => {
    const sig = extractMethodSignature(
      'class Solution:\n    def reverseList(self, head: Optional[ListNode]) -> Optional[ListNode]:\n        return head',
      'python'
    )!;
    const built = buildLeetCodeDriver(
      'class Solution:\n    def reverseList(self, head):\n        return head',
      'python',
      sig
    );
    expect(built.supported).toBe(true);
    expect(built.wrappedCode).toContain('__bmc_to_list_node');
    expect(built.wrappedCode).toContain('__bmc_from_list_node');
    expect(built.wrappedCode).toContain('Cycle detected');
  });

  it('builds LeetCode drivers for Java, C++, JavaScript, and Python', () => {
    const cppSig = extractMethodSignature(
      'class Solution {\npublic:\n    int solve(vector<int>& nums) { return 0; }\n};',
      'cpp'
    )!;
    const cppDriver = buildLeetCodeDriver('class Solution { public: int solve(vector<int>& nums) { return 0; } };', 'cpp', cppSig);
    expect(cppDriver.supported).toBe(true);
    expect(cppDriver.wrappedCode).toContain('int main()');

    const javaSig = extractMethodSignature(
      'public class Solution {\n    public int solve(int[] nums) { return 0; }\n}',
      'java'
    )!;
    const javaDriver = buildLeetCodeDriver('public class Solution { public int solve(int[] nums) { return 0; } }', 'java', javaSig);
    expect(javaDriver.supported).toBe(true);
    expect(javaDriver.wrappedCode).toContain('public class Main');
    expect(javaDriver.wrappedCode).not.toContain('public class Solution');

    const jsSig = extractMethodSignature(
      '/**\n * @param {number[]} nums\n * @return {number}\n */\nvar solve = function(nums) { return 0; };',
      'javascript'
    )!;
    const jsDriver = buildLeetCodeDriver('var solve = function(nums) { return 0; };', 'javascript', jsSig);
    expect(jsDriver.supported).toBe(true);
    expect(jsDriver.wrappedCode).toContain('__bmcDriverMain');
  });
});
