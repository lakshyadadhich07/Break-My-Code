import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractMethodSignature } from '../../src/lib/codeStyle.ts';
import { buildLeetCodeDriver } from '../../src/lib/driverGenerator.ts';

function runJavaProgram(code: string, stdin: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bmc-java-'));
  try {
    const file = path.join(dir, 'Main.java');
    fs.writeFileSync(file, code, 'utf8');
    const comp = spawnSync('javac', [file], { encoding: 'utf8', timeout: 30_000 });
    if (comp.status !== 0) {
      throw new Error(`javac failed: ${comp.stderr || comp.stdout || comp.error?.message || ''}`);
    }
    const run = spawnSync('java', ['-cp', dir, 'Main'], {
      input: stdin,
      encoding: 'utf8',
      timeout: 10_000,
    });
    if (run.status !== 0) {
      throw new Error(`java failed (${run.status}): ${run.stderr || run.stdout}`);
    }
    return run.stdout.trim();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function runCppProgram(code: string, stdin: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bmc-cpp-'));
  try {
    const src = path.join(dir, 'main.cpp');
    const exe = path.join(dir, process.platform === 'win32' ? 'main.exe' : 'main');
    fs.writeFileSync(src, code, 'utf8');
    const comp = spawnSync('g++', ['-std=c++17', src, '-o', exe], {
      encoding: 'utf8',
      timeout: 30_000,
    });
    if (comp.status !== 0) {
      throw new Error(`g++ failed: ${comp.stderr || comp.stdout}`);
    }
    const run = spawnSync(exe, [], {
      input: stdin,
      encoding: 'utf8',
      timeout: 10_000,
    });
    if (run.status !== 0) {
      throw new Error(`cpp binary failed (${run.status}): ${run.stderr || run.stdout}`);
    }
    return run.stdout.trim();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function runJsProgram(code: string, stdin: string): string {
  const run = spawnSync('node', ['-e', code], {
    input: stdin,
    encoding: 'utf8',
    timeout: 10_000,
  });
  if (run.status !== 0) {
    throw new Error(`node failed (${run.status}): ${run.stderr || run.stdout}`);
  }
  return run.stdout.trim();
}

describe('Real compiler & runtime verification (1. Java -> 2. C++ -> 3. JavaScript)', () => {
  it('1. Java: Codeforces class Main, LeetCode arrays/void/ListNode/TreeNode/anyOrder', () => {
    // Codeforces class Main
    const cf = `import java.util.*;
class Main {
    public static void main(String[] args) {
        Scanner sc = new Scanner(System.in);
        System.out.println(sc.nextInt() + sc.nextInt());
    }
}`;
    expect(runJavaProgram(cf, '19 23')).toBe('42');

    // LeetCode array + int[] return + Codeforces n+array stdin compatibility
    const lcArr = `public class Solution {
    public int[] twoSum(int[] nums, int target) {
        for (int i = 0; i < nums.length; i++)
            for (int j = i + 1; j < nums.length; j++)
                if (nums[i] + nums[j] == target) return new int[]{i, j};
        return new int[]{};
    }
}`;
    const arrDriver = buildLeetCodeDriver(lcArr, 'java', extractMethodSignature(lcArr, 'java')!);
    expect(runJavaProgram(arrDriver.wrappedCode, '[2,7,11,15]\n9')).toBe('[0,1]');
    expect(runJavaProgram(arrDriver.wrappedCode, '4\n2 7 11 15\n9')).toBe('[0,1]');

    // Void in-place + anyOrder
    const lcVoid = `class Solution {
    public void sortColors(int[] nums) {
        Arrays.sort(nums);
    }
}`;
    const voidDriver = buildLeetCodeDriver(lcVoid, 'java', extractMethodSignature(lcVoid, 'java')!);
    expect(runJavaProgram(voidDriver.wrappedCode, '[2,0,2,1,1,0]')).toBe('[0,0,1,1,2,2]');

    // ListNode & TreeNode
    const lcList = `class Solution {
    public ListNode reverseList(ListNode head) {
        ListNode prev = null, cur = head;
        while (cur != null) {
            ListNode nxt = cur.next;
            cur.next = prev;
            prev = cur;
            cur = nxt;
        }
        return prev;
    }
}`;
    const listDriver = buildLeetCodeDriver(lcList, 'java', extractMethodSignature(lcList, 'java')!);
    expect(runJavaProgram(listDriver.wrappedCode, '[1,2,3,4]')).toBe('[4,3,2,1]');

    const lcTree = `class Solution {
    public TreeNode invertTree(TreeNode root) {
        if (root == null) return null;
        TreeNode tmp = root.left;
        root.left = invertTree(root.right);
        root.right = invertTree(tmp);
        return root;
    }
}`;
    const treeDriver = buildLeetCodeDriver(lcTree, 'java', extractMethodSignature(lcTree, 'java')!);
    expect(runJavaProgram(treeDriver.wrappedCode, '[4,2,7,1,3,6,9]')).toBe('[4,7,2,9,6,3,1]');

    // anyOrder nested strings
    const lcAny = `class Solution {
    public List<List<String>> groups(String[] strs) {
        return Arrays.asList(Arrays.asList("tea", "eat"), Arrays.asList("bat"));
    }
}`;
    const anySig = extractMethodSignature(lcAny, 'java', 'Return in any order')!;
    expect(runJavaProgram(buildLeetCodeDriver(lcAny, 'java', anySig).wrappedCode, '["x"]')).toBe(
      '[["bat"],["eat","tea"]]'
    );
  }, 90_000);

  it('2. C++: Codeforces + LeetCode vectors/void/ListNode/TreeNode/anyOrder', () => {
    const cf = `#include <iostream>
using namespace std;
int main() { int a, b; cin >> a >> b; cout << a + b << "\\n"; return 0; }`;
    expect(runCppProgram(cf, '19 23')).toBe('42');

    const lcVoid = `class Solution {
public:
    void sortColors(vector<int>& nums) {
        sort(nums.begin(), nums.end());
    }
};`;
    const voidDriver = buildLeetCodeDriver(lcVoid, 'cpp', extractMethodSignature(lcVoid, 'cpp')!);
    expect(runCppProgram(voidDriver.wrappedCode, '[2,0,2,1,1,0]')).toBe('[0,0,1,1,2,2]');
    expect(runCppProgram(voidDriver.wrappedCode, '6\n2 0 2 1 1 0')).toBe('[0,0,1,1,2,2]');

    const lcList = `class Solution {
public:
    ListNode* reverseList(ListNode* head) {
        ListNode* prev = nullptr;
        while (head) {
            ListNode* nxt = head->next;
            head->next = prev;
            prev = head;
            head = nxt;
        }
        return prev;
    }
};`;
    const listDriver = buildLeetCodeDriver(lcList, 'cpp', extractMethodSignature(lcList, 'cpp')!);
    expect(runCppProgram(listDriver.wrappedCode, '[1,2,3,4]')).toBe('[4,3,2,1]');

    const lcTree = `class Solution {
public:
    TreeNode* invertTree(TreeNode* root) {
        if (!root) return nullptr;
        swap(root->left, root->right);
        invertTree(root->left);
        invertTree(root->right);
        return root;
    }
};`;
    const treeDriver = buildLeetCodeDriver(lcTree, 'cpp', extractMethodSignature(lcTree, 'cpp')!);
    expect(runCppProgram(treeDriver.wrappedCode, '[4,2,7,1,3,6,9]')).toBe('[4,7,2,9,6,3,1]');

    const lcAny = `class Solution {
public:
    vector<vector<string>> groups(vector<string>& strs) {
        return {{"tea", "eat"}, {"bat"}};
    }
};`;
    const anySig = extractMethodSignature(lcAny, 'cpp', 'Return in any order')!;
    expect(runCppProgram(buildLeetCodeDriver(lcAny, 'cpp', anySig).wrappedCode, '["x"]')).toBe(
      '[["bat"],["eat","tea"]]'
    );
  }, 90_000);

  it('3. JavaScript: Codeforces + LeetCode arrays/void/ListNode/TreeNode/anyOrder', () => {
    const cf = `const fs = require('fs');
const [a, b] = fs.readFileSync(0, 'utf8').trim().split(/\\s+/).map(Number);
console.log(a + b);`;
    expect(runJsProgram(cf, '19 23')).toBe('42');

    const lcVoid = `/**
 * @param {number[]} nums
 * @return {void}
 */
var sortColors = function(nums) {
    nums.sort((a, b) => a - b);
};`;
    const voidDriver = buildLeetCodeDriver(
      lcVoid,
      'javascript',
      extractMethodSignature(lcVoid, 'javascript')!
    );
    expect(runJsProgram(voidDriver.wrappedCode, '[2,0,2,1,1,0]')).toBe('[0,0,1,1,2,2]');
    expect(runJsProgram(voidDriver.wrappedCode, '6\n2 0 2 1 1 0')).toBe('[0,0,1,1,2,2]');

    const lcList = `/**
 * @param {ListNode} head
 * @return {ListNode}
 */
var reverseList = function(head) {
    let prev = null, cur = head;
    while (cur) {
        const nxt = cur.next;
        cur.next = prev;
        prev = cur;
        cur = nxt;
    }
    return prev;
};`;
    const listDriver = buildLeetCodeDriver(
      lcList,
      'javascript',
      extractMethodSignature(lcList, 'javascript')!
    );
    expect(runJsProgram(listDriver.wrappedCode, '[1,2,3,4]')).toBe('[4,3,2,1]');

    const lcTree = `/**
 * @param {TreeNode} root
 * @return {TreeNode}
 */
var invertTree = function(root) {
    if (!root) return null;
    const tmp = root.left;
    root.left = invertTree(root.right);
    root.right = invertTree(tmp);
    return root;
};`;
    const treeDriver = buildLeetCodeDriver(
      lcTree,
      'javascript',
      extractMethodSignature(lcTree, 'javascript')!
    );
    expect(runJsProgram(treeDriver.wrappedCode, '[4,2,7,1,3,6,9]')).toBe('[4,7,2,9,6,3,1]');

    const lcAny = `/**
 * @param {string[]} strs
 * @return {string[][]}
 */
var groups = function(strs) {
    return [["tea", "eat"], ["bat"]];
};`;
    const anySig = extractMethodSignature(lcAny, 'javascript', 'Return in any order')!;
    expect(
      runJsProgram(buildLeetCodeDriver(lcAny, 'javascript', anySig).wrappedCode, '["x"]')
    ).toBe('[["bat"],["eat","tea"]]');
  }, 15_000);
});
