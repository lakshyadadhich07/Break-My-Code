import { describe, expect, it } from 'vitest';
import {
  detectCodeStyle,
  extractMethodSignature,
} from '../codeStyle';
import {
  buildLeetCodeDriver,
  buildPythonLeetCodeDriver,
} from '../driverGenerator';
import { reorderJavaForSingleFileRunner } from '../javaReorder';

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

    // Enforce single-file launcher order: imports -> Main -> main() -> JsonParser -> Solution
    const mainPos = javaDriver.wrappedCode.indexOf('public class Main');
    const mainFnPos = javaDriver.wrappedCode.indexOf('public static void main(');
    const jsonParserPos = javaDriver.wrappedCode.indexOf('static final class JsonParser');
    const solutionPos = javaDriver.wrappedCode.indexOf('class Solution');
    expect(mainPos).toBeGreaterThan(-1);
    expect(mainPos).toBeLessThan(mainFnPos);
    expect(mainFnPos).toBeLessThan(jsonParserPos);
    expect(jsonParserPos).toBeLessThan(solutionPos);

    const jsSig = extractMethodSignature(
      '/**\n * @param {number[]} nums\n * @return {number}\n */\nvar solve = function(nums) { return 0; };',
      'javascript'
    )!;
    const jsDriver = buildLeetCodeDriver('var solve = function(nums) { return 0; };', 'javascript', jsSig);
    expect(jsDriver.supported).toBe(true);
    expect(jsDriver.wrappedCode).toContain('__bmcDriverMain');
  });

  it('safely reorders Java Codeforces files with helper classes before Main and nested classes above main()', () => {
    const raw = `import java.io.*;
import java.util.*;

// Helper scanner before Main containing "{ class Fake }" inside comment/string
class FastScanner {
    String note = "class NotAClass { }";
    int readOne(Scanner sc) { return sc.nextInt(); }
}

public class Main {
    static class Pair {
        int a, b;
        Pair(int a, int b) { this.a = a; this.b = b; }
    }
    static final int OFFSET = 10;
    public static void main(String[] args) {
        Scanner sc = new Scanner(System.in);
        FastScanner fs = new FastScanner();
        Pair p = new Pair(fs.readOne(sc), fs.readOne(sc));
        System.out.println(p.a + p.b + OFFSET);
    }
}`;
    const reordered = reorderJavaForSingleFileRunner(raw);
    const idxMain = reordered.indexOf('public class Main');
    const idxFastScanner = reordered.indexOf('class FastScanner');
    const idxMainFn = reordered.indexOf('public static void main(');
    const idxNestedPair = reordered.indexOf('static class Pair');
    expect(idxMain).toBeGreaterThan(-1);
    expect(idxMain).toBeLessThan(idxFastScanner);
    expect(idxMainFn).toBeGreaterThan(idxMain);
    expect(idxMainFn).toBeLessThan(idxNestedPair);
    expect(reordered).toContain('static final int OFFSET = 10;');
  });

  it('normalizes JS number[][] JSDoc types and uses bits/stdc++.h in C++ LeetCode driver', () => {
    const jsGrid = `/**
 * @param {number[][]} matrix
 * @return {number[][]}
 */
var transpose = function(matrix) {
    return matrix;
};`;
    const jsSig = extractMethodSignature(jsGrid, 'javascript')!;
    expect(jsSig.params[0].type).toBe('list[list[int]]');
    expect(jsSig.returnType).toBe('list[list[int]]');
    expect(jsSig.unsupportedTypes).toEqual([]);
    expect(buildLeetCodeDriver(jsGrid, 'javascript', jsSig).supported).toBe(true);

    const cppStl = `class Solution {
public:
    string kthDistinct(vector<string>& arr, int k) {
        unordered_map<string, int> m;
        for (auto& s : arr) m[s]++;
        for (auto& s : arr) if (m[s] == 1 && --k == 0) return s;
        return "";
    }
};`;
    const cppSig = extractMethodSignature(cppStl, 'cpp')!;
    const cppBuilt = buildLeetCodeDriver(cppStl, 'cpp', cppSig);
    expect(cppBuilt.supported).toBe(true);
    expect(cppBuilt.wrappedCode).toContain('#include <bits/stdc++.h>');
    expect(cppBuilt.wrappedCode).toContain('using namespace std;');
  });
});
