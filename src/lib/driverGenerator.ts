import {
  type MethodSignature,
  collectUnsupportedTypes,
  normalizeTypeName,
} from './codeStyle.ts';
import type { SupportedLanguage } from './types.ts';

export interface DriverBuildResult {
  supported: boolean;
  wrappedCode: string;
  unsupportedReason?: string;
}

export interface LanguageDriverBuilder {
  language: SupportedLanguage;
  wrapLeetCodeCode: (code: string, signature: MethodSignature) => DriverBuildResult;
}

function validateSignatureCommon(
  signature: MethodSignature
): {
  ok: true;
  params: Array<{ name: string; type: string; rawType: string }>;
  returnType: string;
  rawReturnType: string;
} | { ok: false; reason: string } {
  if (!signature.methodName.trim()) {
    return {
      ok: false,
      reason: 'Method name is missing from the LeetCode signature.',
    };
  }

  const params = signature.params.map((p) => ({
    name: p.name,
    type: normalizeTypeName(p.type),
    rawType: p.rawType ?? p.type,
  }));
  const returnType = normalizeTypeName(signature.returnType);
  const rawReturnType = signature.rawReturnType ?? signature.returnType;

  const unsupported = collectUnsupportedTypes(params, returnType);
  if (unsupported.length > 0) {
    return {
      ok: false,
      reason: `Unsupported LeetCode parameter or return type(s): ${unsupported.join(', ')}. Confirm or update the types, or switch to Codeforces style.`,
    };
  }

  if (returnType === 'void' && signature.inPlaceParamIndex === null) {
    return {
      ok: false,
      reason:
        'Void/in-place method has no target parameter index to print after mutation.',
    };
  }

  return { ok: true, params, returnType, rawReturnType };
}

// ============================================================================
// 1. JAVA LEETCODE DRIVER
// ============================================================================

function toJavaType(normType: string, rawType: string): string {
  const isLong = /\blong\b/.test(rawType);
  const isList = /\bList\s*</.test(rawType);
  switch (normType) {
    case 'int':
      return isLong ? 'long' : 'int';
    case 'float':
      return 'double';
    case 'bool':
      return 'boolean';
    case 'str':
      return 'String';
    case 'list[int]':
      return isList ? 'List<Integer>' : isLong ? 'long[]' : 'int[]';
    case 'list[float]':
      return isList ? 'List<Double>' : 'double[]';
    case 'list[bool]':
      return isList ? 'List<Boolean>' : 'boolean[]';
    case 'list[str]':
      return isList ? 'List<String>' : 'String[]';
    case 'list[list[int]]':
      return isList ? 'List<List<Integer>>' : 'int[][]';
    case 'list[list[str]]':
      return isList ? 'List<List<String>>' : 'String[][]';
    case 'ListNode':
      return 'ListNode';
    case 'TreeNode':
      return 'TreeNode';
    case 'void':
      return 'void';
    default:
      return 'Object';
  }
}

function buildJavaExtractorExpr(
  argExpr: string,
  normType: string,
  rawType: string
): string {
  const isLong = /\blong\b/.test(rawType);
  const isList = /\bList\s*</.test(rawType);
  switch (normType) {
    case 'int':
      return isLong ? `__bmcAsLong(${argExpr})` : `__bmcAsInt(${argExpr})`;
    case 'float':
      return `__bmcAsDouble(${argExpr})`;
    case 'bool':
      return `__bmcAsBool(${argExpr})`;
    case 'str':
      return `__bmcAsString(${argExpr})`;
    case 'list[int]':
      return isList
        ? `__bmcToIntList(${argExpr})`
        : isLong
          ? `__bmcToLongArr(${argExpr})`
          : `__bmcToIntArr(${argExpr})`;
    case 'list[float]':
      return isList ? `__bmcToDoubleList(${argExpr})` : `__bmcToDoubleArr(${argExpr})`;
    case 'list[bool]':
      return isList ? `__bmcToBoolList(${argExpr})` : `__bmcToBoolArr(${argExpr})`;
    case 'list[str]':
      return isList ? `__bmcToStringList(${argExpr})` : `__bmcToStringArr(${argExpr})`;
    case 'list[list[int]]':
      return isList ? `__bmcToIntList2D(${argExpr})` : `__bmcToIntArr2D(${argExpr})`;
    case 'list[list[str]]':
      return isList ? `__bmcToStringList2D(${argExpr})` : `__bmcToStringArr2D(${argExpr})`;
    case 'ListNode':
      return `__bmcToListNode(${argExpr})`;
    case 'TreeNode':
      return `__bmcToTreeNode(${argExpr})`;
    default:
      return argExpr;
  }
}

export function buildJavaLeetCodeDriver(
  code: string,
  signature: MethodSignature
): DriverBuildResult {
  const validated = validateSignatureCommon(signature);
  if (!validated.ok) {
    return { supported: false, wrappedCode: '', unsupportedReason: validated.reason };
  }

  const { params, returnType, rawReturnType } = validated;
  const needsListNode =
    params.some((p) => p.type === 'ListNode') || returnType === 'ListNode';
  const needsTreeNode =
    params.some((p) => p.type === 'TreeNode') || returnType === 'TreeNode';

  // Extract user imports to place cleanly at the top of Main.java
  const importLines: string[] = [];
  const bodyLines: string[] = [];
  for (const line of code.split(/\r?\n/)) {
    if (/^\s*import\s+/.test(line)) {
      importLines.push(line.trim());
    } else {
      bodyLines.push(line);
    }
  }
  const cleanUserCode = bodyLines
    .join('\n')
    .replace(/\bpublic\s+class\s+Solution\b/g, 'class Solution');

  const nodeDefs: string[] = [];
  if (needsListNode && !/\bclass\s+ListNode\b/.test(cleanUserCode)) {
    nodeDefs.push(
      'class ListNode {',
      '    int val;',
      '    ListNode next;',
      '    ListNode() {}',
      '    ListNode(int val) { this.val = val; }',
      '    ListNode(int val, ListNode next) { this.val = val; this.next = next; }',
      '}'
    );
  }
  if (needsTreeNode && !/\bclass\s+TreeNode\b/.test(cleanUserCode)) {
    nodeDefs.push(
      'class TreeNode {',
      '    int val;',
      '    TreeNode left;',
      '    TreeNode right;',
      '    TreeNode() {}',
      '    TreeNode(int val) { this.val = val; }',
      '    TreeNode(int val, TreeNode left, TreeNode right) { this.val = val; this.left = left; this.right = right; }',
      '}'
    );
  }

  const paramTypesArrayLiteral = params
    .map((p) => JSON.stringify(p.type))
    .join(', ');

  const argDecls = params.map((p, idx) => {
    const jType = toJavaType(p.type, p.rawType);
    const expr = buildJavaExtractorExpr(`rawArgs.get(${idx})`, p.type, p.rawType);
    return `        ${jType} arg${idx} = ${expr};`;
  });

  const callArgs = params.map((_p, idx) => `arg${idx}`).join(', ');
  const targetInvoke = signature.className
    ? `new ${signature.className}().${signature.methodName}(${callArgs})`
    : `${signature.methodName}(${callArgs})`;

  const isVoid = returnType === 'void';
  const outNormType = isVoid
    ? params[signature.inPlaceParamIndex as number].type
    : returnType;
  const outRawType = isVoid
    ? params[signature.inPlaceParamIndex as number].rawType
    : rawReturnType;
  const outJavaType = toJavaType(outNormType, outRawType);

  const execAndPrint = isVoid
    ? `        ${targetInvoke};\n        System.out.println(__bmcFormatOutput(arg${signature.inPlaceParamIndex}, ${JSON.stringify(outNormType)}, ${signature.anyOrder ? 'true' : 'false'}));`
    : `        ${outJavaType} __bmcResult = ${targetInvoke};\n        System.out.println(__bmcFormatOutput(__bmcResult, ${JSON.stringify(outNormType)}, ${signature.anyOrder ? 'true' : 'false'}));`;

  const uniqueImports = Array.from(
    new Set([
      'import java.io.*;',
      'import java.util.*;',
      ...importLines,
    ])
  ).join('\n');

  const wrappedCode = `${uniqueImports}

public class Main {
    private static final String[] PARAM_TYPES = new String[]{${paramTypesArrayLiteral}};

    public static void main(String[] args) throws Exception {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
        int read;
        while ((read = System.in.read(buf)) != -1) {
            baos.write(buf, 0, read);
        }
        String rawStdin = baos.toString("UTF-8");
        List<Object> rawArgs = __bmcParseArgs(rawStdin, PARAM_TYPES);
${argDecls.join('\n')}
${execAndPrint}
    }

    static final class JsonParser {
        private final String s;
        private int pos = 0;
        JsonParser(String s) { this.s = s; }
        void skipWs() {
            while (pos < s.length() && Character.isWhitespace(s.charAt(pos))) pos++;
        }
        boolean atEnd() { skipWs(); return pos >= s.length(); }
        Object parse() {
            skipWs();
            if (pos >= s.length()) throw new RuntimeException("Unexpected end of JSON");
            char c = s.charAt(pos);
            if (c == '[') return parseArray();
            if (c == '"') return parseString();
            if (c == 't' && s.startsWith("true", pos)) { pos += 4; return Boolean.TRUE; }
            if (c == 'f' && s.startsWith("false", pos)) { pos += 5; return Boolean.FALSE; }
            if (c == 'n' && s.startsWith("null", pos)) { pos += 4; return null; }
            return parseNumber();
        }
        List<Object> parseArray() {
            pos++; // '['
            List<Object> res = new ArrayList<>();
            skipWs();
            if (pos < s.length() && s.charAt(pos) == ']') { pos++; return res; }
            while (pos < s.length()) {
                res.add(parse());
                skipWs();
                if (pos < s.length() && s.charAt(pos) == ',') { pos++; continue; }
                if (pos < s.length() && s.charAt(pos) == ']') { pos++; return res; }
                throw new RuntimeException("Expected ',' or ']' in JSON array");
            }
            throw new RuntimeException("Unterminated JSON array");
        }
        String parseString() {
            pos++; // '"'
            StringBuilder sb = new StringBuilder();
            while (pos < s.length()) {
                char c = s.charAt(pos++);
                if (c == '"') return sb.toString();
                if (c == '\\\\' && pos < s.length()) {
                    char n = s.charAt(pos++);
                    if (n == 'n') sb.append('\\n');
                    else if (n == 'r') sb.append('\\r');
                    else if (n == 't') sb.append('\\t');
                    else sb.append(n);
                } else {
                    sb.append(c);
                }
            }
            throw new RuntimeException("Unterminated JSON string");
        }
        Number parseNumber() {
            int start = pos;
            if (s.charAt(pos) == '-') pos++;
            while (pos < s.length() && (Character.isDigit(s.charAt(pos)) || s.charAt(pos) == '.' || s.charAt(pos) == 'e' || s.charAt(pos) == 'E' || s.charAt(pos) == '+' || s.charAt(pos) == '-')) {
                if ((s.charAt(pos) == '+' || s.charAt(pos) == '-') && pos > start && s.charAt(pos - 1) != 'e' && s.charAt(pos - 1) != 'E') break;
                pos++;
            }
            String numStr = s.substring(start, pos);
            if (numStr.isEmpty()) throw new RuntimeException("Invalid JSON number at " + start);
            if (numStr.contains(".") || numStr.contains("e") || numStr.contains("E")) {
                return Double.parseDouble(numStr);
            }
            return Long.parseLong(numStr);
        }
    }

    static List<Object> __bmcParseArgs(String rawStdin, String[] paramTypes) {
        List<String> lines = new ArrayList<>();
        for (String ln : rawStdin.split("\\\\r?\\\\n")) {
            String t = ln.trim();
            if (!t.isEmpty()) lines.add(t);
        }
        if (lines.size() == paramTypes.length && !paramTypes[0].isEmpty()) {
            try {
                List<Object> parsed = new ArrayList<>();
                boolean ok = true;
                for (String ln : lines) {
                    JsonParser p = new JsonParser(ln);
                    Object v = p.parse();
                    if (!p.atEnd()) { ok = false; break; }
                    parsed.add(v);
                }
                if (ok) return parsed;
            } catch (Exception ignored) {}
        }
        if (lines.size() == 1 && paramTypes.length > 1) {
            try {
                JsonParser p = new JsonParser(lines.get(0));
                Object v = p.parse();
                if (p.atEnd() && v instanceof List<?>) {
                    @SuppressWarnings("unchecked")
                    List<Object> arr = (List<Object>) v;
                    if (arr.size() == paramTypes.length) return arr;
                }
            } catch (Exception ignored) {}
        }
        String trimmed = rawStdin.trim();
        String[] toks = trimmed.isEmpty() ? new String[0] : trimmed.split("\\\\s+");
        int idx = 0;
        List<Object> args = new ArrayList<>();
        for (int pI = 0; pI < paramTypes.length; pI++) {
            String typ = paramTypes[pI];
            if (typ.equals("int")) {
                args.add(Long.parseLong(toks[idx++]));
            } else if (typ.equals("float")) {
                args.add(Double.parseDouble(toks[idx++]));
            } else if (typ.equals("bool")) {
                String tok = toks[idx++].toLowerCase();
                args.add(tok.equals("true") || tok.equals("1") || tok.equals("yes"));
            } else if (typ.equals("str")) {
                args.add(toks[idx++]);
            } else {
                int remScalar = 0;
                for (int j = pI + 1; j < paramTypes.length; j++) {
                    String rt = paramTypes[j];
                    if (rt.equals("int") || rt.equals("float") || rt.equals("bool") || rt.equals("str")) remScalar++;
                }
                int avail = Math.max(0, toks.length - idx - remScalar);
                if (!typ.equals("TreeNode") && avail >= 1) {
                    try {
                        int maybeN = Integer.parseInt(toks[idx]);
                        if (maybeN >= 0 && maybeN == avail - 1) {
                            idx++;
                            avail--;
                        }
                    } catch (Exception ignored) {}
                }
                List<Object> list = new ArrayList<>();
                for (int k = 0; k < avail; k++) {
                    String tok = toks[idx++];
                    if (typ.equals("TreeNode") && (tok.equalsIgnoreCase("null") || tok.equalsIgnoreCase("none"))) {
                        list.add(null);
                    } else if (typ.equals("list[int]") || typ.equals("ListNode") || typ.equals("TreeNode")) {
                        list.add(Long.parseLong(tok));
                    } else if (typ.equals("list[float]")) {
                        list.add(Double.parseDouble(tok));
                    } else if (typ.equals("list[bool]")) {
                        list.add(tok.equalsIgnoreCase("true") || tok.equals("1"));
                    } else {
                        list.add(tok);
                    }
                }
                args.add(list);
            }
        }
        return args;
    }

    static int __bmcAsInt(Object o) { return ((Number) o).intValue(); }
    static long __bmcAsLong(Object o) { return ((Number) o).longValue(); }
    static double __bmcAsDouble(Object o) { return ((Number) o).doubleValue(); }
    static boolean __bmcAsBool(Object o) { return (Boolean) o; }
    static String __bmcAsString(Object o) { return String.valueOf(o); }

    @SuppressWarnings("unchecked")
    static int[] __bmcToIntArr(Object o) {
        List<Object> l = (List<Object>) o;
        int[] a = new int[l.size()];
        for (int i = 0; i < l.size(); i++) a[i] = ((Number) l.get(i)).intValue();
        return a;
    }
    @SuppressWarnings("unchecked")
    static long[] __bmcToLongArr(Object o) {
        List<Object> l = (List<Object>) o;
        long[] a = new long[l.size()];
        for (int i = 0; i < l.size(); i++) a[i] = ((Number) l.get(i)).longValue();
        return a;
    }
    @SuppressWarnings("unchecked")
    static List<Integer> __bmcToIntList(Object o) {
        List<Object> l = (List<Object>) o;
        List<Integer> a = new ArrayList<>(l.size());
        for (Object x : l) a.add(((Number) x).intValue());
        return a;
    }
    @SuppressWarnings("unchecked")
    static double[] __bmcToDoubleArr(Object o) {
        List<Object> l = (List<Object>) o;
        double[] a = new double[l.size()];
        for (int i = 0; i < l.size(); i++) a[i] = ((Number) l.get(i)).doubleValue();
        return a;
    }
    @SuppressWarnings("unchecked")
    static List<Double> __bmcToDoubleList(Object o) {
        List<Object> l = (List<Object>) o;
        List<Double> a = new ArrayList<>(l.size());
        for (Object x : l) a.add(((Number) x).doubleValue());
        return a;
    }
    @SuppressWarnings("unchecked")
    static boolean[] __bmcToBoolArr(Object o) {
        List<Object> l = (List<Object>) o;
        boolean[] a = new boolean[l.size()];
        for (int i = 0; i < l.size(); i++) a[i] = (Boolean) l.get(i);
        return a;
    }
    @SuppressWarnings("unchecked")
    static List<Boolean> __bmcToBoolList(Object o) {
        List<Object> l = (List<Object>) o;
        List<Boolean> a = new ArrayList<>(l.size());
        for (Object x : l) a.add((Boolean) x);
        return a;
    }
    @SuppressWarnings("unchecked")
    static String[] __bmcToStringArr(Object o) {
        List<Object> l = (List<Object>) o;
        String[] a = new String[l.size()];
        for (int i = 0; i < l.size(); i++) a[i] = String.valueOf(l.get(i));
        return a;
    }
    @SuppressWarnings("unchecked")
    static List<String> __bmcToStringList(Object o) {
        List<Object> l = (List<Object>) o;
        List<String> a = new ArrayList<>(l.size());
        for (Object x : l) a.add(String.valueOf(x));
        return a;
    }
    @SuppressWarnings("unchecked")
    static int[][] __bmcToIntArr2D(Object o) {
        List<Object> l = (List<Object>) o;
        int[][] a = new int[l.size()][];
        for (int i = 0; i < l.size(); i++) a[i] = __bmcToIntArr(l.get(i));
        return a;
    }
    @SuppressWarnings("unchecked")
    static List<List<Integer>> __bmcToIntList2D(Object o) {
        List<Object> l = (List<Object>) o;
        List<List<Integer>> a = new ArrayList<>(l.size());
        for (Object x : l) a.add(__bmcToIntList(x));
        return a;
    }
    @SuppressWarnings("unchecked")
    static String[][] __bmcToStringArr2D(Object o) {
        List<Object> l = (List<Object>) o;
        String[][] a = new String[l.size()][];
        for (int i = 0; i < l.size(); i++) a[i] = __bmcToStringArr(l.get(i));
        return a;
    }
    @SuppressWarnings("unchecked")
    static List<List<String>> __bmcToStringList2D(Object o) {
        List<Object> l = (List<Object>) o;
        List<List<String>> a = new ArrayList<>(l.size());
        for (Object x : l) a.add(__bmcToStringList(x));
        return a;
    }

${
  needsListNode
    ? `    @SuppressWarnings("unchecked")
    static ListNode __bmcToListNode(Object o) {
        if (o == null) return null;
        List<Object> arr = (List<Object>) o;
        ListNode dummy = new ListNode(0);
        ListNode cur = dummy;
        for (Object x : arr) {
            cur.next = new ListNode(((Number) x).intValue());
            cur = cur.next;
        }
        return dummy.next;
    }

    static List<Object> __bmcFromListNode(ListNode head) {
        List<Object> out = new ArrayList<>();
        IdentityHashMap<ListNode, Boolean> seen = new IdentityHashMap<>();
        ListNode cur = head;
        int steps = 0;
        while (cur != null) {
            if (seen.containsKey(cur) || steps > 100000) {
                throw new RuntimeException("Cycle detected while reading linked list output");
            }
            seen.put(cur, Boolean.TRUE);
            out.add(cur.val);
            cur = cur.next;
            steps++;
        }
        return out;
    }`
    : ''
}

${
  needsTreeNode
    ? `    @SuppressWarnings("unchecked")
    static TreeNode __bmcToTreeNode(Object o) {
        if (o == null) return null;
        List<Object> arr = (List<Object>) o;
        if (arr.isEmpty() || arr.get(0) == null) return null;
        TreeNode root = new TreeNode(((Number) arr.get(0)).intValue());
        Queue<TreeNode> q = new LinkedList<>();
        q.add(root);
        int i = 1;
        while (!q.isEmpty() && i < arr.size()) {
            TreeNode node = q.poll();
            if (i < arr.size() && arr.get(i) != null) {
                node.left = new TreeNode(((Number) arr.get(i)).intValue());
                q.add(node.left);
            }
            i++;
            if (i < arr.size() && arr.get(i) != null) {
                node.right = new TreeNode(((Number) arr.get(i)).intValue());
                q.add(node.right);
            }
            i++;
        }
        return root;
    }

    static List<Object> __bmcFromTreeNode(TreeNode root) {
        List<Object> out = new ArrayList<>();
        if (root == null) return out;
        Queue<TreeNode> q = new LinkedList<>();
        q.add(root);
        int steps = 0;
        while (!q.isEmpty()) {
            TreeNode node = q.poll();
            steps++;
            if (steps > 200000) {
                throw new RuntimeException("Tree output exceeded size limit or contains a cycle");
            }
            if (node == null) {
                out.add(null);
            } else {
                out.add(node.val);
                q.add(node.left);
                q.add(node.right);
            }
        }
        while (!out.isEmpty() && out.get(out.size() - 1) == null) {
            out.remove(out.size() - 1);
        }
        return out;
    }`
    : ''
}

    static String __bmcEscapeJsonStr(String s) {
        StringBuilder sb = new StringBuilder();
        sb.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '\\\\') sb.append('\\\\').append('\\\\');
            else if (c == '"') sb.append('\\\\').append('"');
            else if (c == '\\n') sb.append('\\\\').append('n');
            else if (c == '\\r') sb.append('\\\\').append('r');
            else if (c == '\\t') sb.append('\\\\').append('t');
            else sb.append(c);
        }
        sb.append('"');
        return sb.toString();
    }

    static String __bmcToJson(Object val) {
        if (val == null) return "null";
        if (val instanceof Boolean || val instanceof Number) return String.valueOf(val);
        if (val instanceof String) return __bmcEscapeJsonStr((String) val);
        if (val instanceof int[]) {
            int[] a = (int[]) val;
            StringBuilder sb = new StringBuilder("[");
            for (int i = 0; i < a.length; i++) { if (i > 0) sb.append(','); sb.append(a[i]); }
            return sb.append(']').toString();
        }
        if (val instanceof long[]) {
            long[] a = (long[]) val;
            StringBuilder sb = new StringBuilder("[");
            for (int i = 0; i < a.length; i++) { if (i > 0) sb.append(','); sb.append(a[i]); }
            return sb.append(']').toString();
        }
        if (val instanceof double[]) {
            double[] a = (double[]) val;
            StringBuilder sb = new StringBuilder("[");
            for (int i = 0; i < a.length; i++) { if (i > 0) sb.append(','); sb.append(a[i]); }
            return sb.append(']').toString();
        }
        if (val instanceof boolean[]) {
            boolean[] a = (boolean[]) val;
            StringBuilder sb = new StringBuilder("[");
            for (int i = 0; i < a.length; i++) { if (i > 0) sb.append(','); sb.append(a[i]); }
            return sb.append(']').toString();
        }
        if (val instanceof String[]) {
            String[] a = (String[]) val;
            StringBuilder sb = new StringBuilder("[");
            for (int i = 0; i < a.length; i++) { if (i > 0) sb.append(','); sb.append(__bmcEscapeJsonStr(a[i])); }
            return sb.append(']').toString();
        }
        if (val instanceof int[][]) {
            int[][] a = (int[][]) val;
            StringBuilder sb = new StringBuilder("[");
            for (int i = 0; i < a.length; i++) { if (i > 0) sb.append(','); sb.append(__bmcToJson(a[i])); }
            return sb.append(']').toString();
        }
        if (val instanceof String[][]) {
            String[][] a = (String[][]) val;
            StringBuilder sb = new StringBuilder("[");
            for (int i = 0; i < a.length; i++) { if (i > 0) sb.append(','); sb.append(__bmcToJson(a[i])); }
            return sb.append(']').toString();
        }
        if (val instanceof List<?>) {
            List<?> l = (List<?>) val;
            StringBuilder sb = new StringBuilder("[");
            for (int i = 0; i < l.size(); i++) { if (i > 0) sb.append(','); sb.append(__bmcToJson(l.get(i))); }
            return sb.append(']').toString();
        }
        return __bmcEscapeJsonStr(String.valueOf(val));
    }

    static List<Object> __bmcToBoxedList(Object val) {
        List<Object> res = new ArrayList<>();
        if (val instanceof int[]) { for (int x : (int[]) val) res.add(x); }
        else if (val instanceof long[]) { for (long x : (long[]) val) res.add(x); }
        else if (val instanceof double[]) { for (double x : (double[]) val) res.add(x); }
        else if (val instanceof boolean[]) { for (boolean x : (boolean[]) val) res.add(x); }
        else if (val instanceof String[]) { Collections.addAll(res, (String[]) val); }
        else if (val instanceof int[][]) { for (int[] x : (int[][]) val) res.add(__bmcToBoxedList(x)); }
        else if (val instanceof String[][]) { for (String[] x : (String[][]) val) res.add(__bmcToBoxedList(x)); }
        else if (val instanceof List<?>) {
            for (Object item : (List<?>) val) {
                if (item instanceof List<?> || (item != null && item.getClass().isArray())) {
                    res.add(__bmcToBoxedList(item));
                } else {
                    res.add(item);
                }
            }
        }
        return res;
    }

    static String __bmcFormatOutput(Object val, String typ, boolean anyOrder) {
${needsListNode ? '        if (typ.equals("ListNode")) { val = __bmcFromListNode((ListNode) val); typ = "list[int]"; }\n' : ''}${needsTreeNode ? '        if (typ.equals("TreeNode")) { val = __bmcFromTreeNode((TreeNode) val); typ = "list[int]"; }\n' : ''}        if (typ.equals("int") || typ.equals("float") || typ.equals("str")) {
            return String.valueOf(val);
        }
        if (anyOrder && typ.startsWith("list[")) {
            List<Object> items = __bmcToBoxedList(val);
            List<String> serialized = new ArrayList<>(items.size());
            for (Object item : items) {
                if (item instanceof List<?>) {
                    List<String> inner = new ArrayList<>();
                    for (Object sub : (List<?>) item) inner.add(__bmcToJson(sub));
                    Collections.sort(inner);
                    serialized.add("[" + String.join(",", inner) + "]");
                } else {
                    serialized.add(__bmcToJson(item));
                }
            }
            Collections.sort(serialized);
            return "[" + String.join(",", serialized) + "]";
        }
        return __bmcToJson(val);
    }
}

${nodeDefs.join('\n')}

${cleanUserCode}
`;

  return { supported: true, wrappedCode };
}

// ============================================================================
// 2. C++ LEETCODE DRIVER
// ============================================================================

function toCppType(normType: string, rawType: string): string {
  const isLong = /\blong\s+long\b|\blong\b/.test(rawType);
  switch (normType) {
    case 'int':
      return isLong ? 'long long' : 'int';
    case 'float':
      return 'double';
    case 'bool':
      return 'bool';
    case 'str':
      return 'string';
    case 'list[int]':
      return isLong ? 'vector<long long>' : 'vector<int>';
    case 'list[float]':
      return 'vector<double>';
    case 'list[bool]':
      return 'vector<bool>';
    case 'list[str]':
      return 'vector<string>';
    case 'list[list[int]]':
      return isLong ? 'vector<vector<long long>>' : 'vector<vector<int>>';
    case 'list[list[str]]':
      return 'vector<vector<string>>';
    case 'ListNode':
      return 'ListNode*';
    case 'TreeNode':
      return 'TreeNode*';
    case 'void':
      return 'void';
    default:
      return 'int';
  }
}

function buildCppExtractorExpr(argExpr: string, normType: string, rawType: string): string {
  const isLong = /\blong\s+long\b|\blong\b/.test(rawType);
  switch (normType) {
    case 'int':
      return isLong ? `__bmcAsI64(${argExpr})` : `__bmcAsI32(${argExpr})`;
    case 'float':
      return `__bmcAsF64(${argExpr})`;
    case 'bool':
      return `__bmcAsBool(${argExpr})`;
    case 'str':
      return `__bmcAsStr(${argExpr})`;
    case 'list[int]':
      return isLong ? `__bmcToVecI64(${argExpr})` : `__bmcToVecI32(${argExpr})`;
    case 'list[float]':
      return `__bmcToVecF64(${argExpr})`;
    case 'list[bool]':
      return `__bmcToVecBool(${argExpr})`;
    case 'list[str]':
      return `__bmcToVecStr(${argExpr})`;
    case 'list[list[int]]':
      return isLong ? `__bmcToVecVecI64(${argExpr})` : `__bmcToVecVecI32(${argExpr})`;
    case 'list[list[str]]':
      return `__bmcToVecVecStr(${argExpr})`;
    case 'ListNode':
      return `__bmcToListNode(${argExpr})`;
    case 'TreeNode':
      return `__bmcToTreeNode(${argExpr})`;
    default:
      return argExpr;
  }
}

export function buildCppLeetCodeDriver(
  code: string,
  signature: MethodSignature
): DriverBuildResult {
  const validated = validateSignatureCommon(signature);
  if (!validated.ok) {
    return { supported: false, wrappedCode: '', unsupportedReason: validated.reason };
  }

  const { params, returnType, rawReturnType } = validated;
  const needsListNode =
    params.some((p) => p.type === 'ListNode') || returnType === 'ListNode';
  const needsTreeNode =
    params.some((p) => p.type === 'TreeNode') || returnType === 'TreeNode';

  const nodeDefs: string[] = [];
  if (needsListNode && !/\b(?:struct|class)\s+ListNode\b/.test(code)) {
    nodeDefs.push(
      'struct ListNode {',
      '    int val;',
      '    ListNode *next;',
      '    ListNode() : val(0), next(nullptr) {}',
      '    ListNode(int x) : val(x), next(nullptr) {}',
      '    ListNode(int x, ListNode *next) : val(x), next(next) {}',
      '};'
    );
  }
  if (needsTreeNode && !/\b(?:struct|class)\s+TreeNode\b/.test(code)) {
    nodeDefs.push(
      'struct TreeNode {',
      '    int val;',
      '    TreeNode *left;',
      '    TreeNode *right;',
      '    TreeNode() : val(0), left(nullptr), right(nullptr) {}',
      '    TreeNode(int x) : val(x), left(nullptr), right(nullptr) {}',
      '    TreeNode(int x, TreeNode *left, TreeNode *right) : val(x), left(left), right(right) {}',
      '};'
    );
  }

  const paramTypesCpp = params.map((p) => JSON.stringify(p.type)).join(', ');
  const argDecls = params.map((p, idx) => {
    const cType = toCppType(p.type, p.rawType);
    const expr = buildCppExtractorExpr(`rawArgs[${idx}]`, p.type, p.rawType);
    return `    ${cType} arg${idx} = ${expr};`;
  });

  const callArgs = params.map((_p, idx) => `arg${idx}`).join(', ');
  const callExpr = signature.className
    ? `${signature.className}().${signature.methodName}(${callArgs})`
    : `${signature.methodName}(${callArgs})`;

  const isVoid = returnType === 'void';
  const outIdx = signature.inPlaceParamIndex as number;
  const outType = isVoid ? params[outIdx].type : returnType;
  const outRawType = isVoid ? params[outIdx].rawType : rawReturnType;
  const cppRetType = toCppType(outType, outRawType);
  const anyOrderBool = signature.anyOrder ? 'true' : 'false';

  const printerCall = (expr: string, typ: string) => {
    if (typ === 'ListNode') return `__bmcPrintListNode(${expr})`;
    if (typ === 'TreeNode') return `__bmcPrintTreeNode(${expr})`;
    if (typ === 'int' || typ === 'float' || typ === 'str') return `__bmcPrintScalar(${expr})`;
    return `__bmcPrintJson(${expr}, ${anyOrderBool})`;
  };

  const execBlock = isVoid
    ? `    ${callExpr};\n    cout << ${printerCall(`arg${outIdx}`, outType)} << "\\n";`
    : `    ${cppRetType} __bmcRes = ${callExpr};\n    cout << ${printerCall('__bmcRes', outType)} << "\\n";`;

  const wrappedCode = `#include <iostream>
#include <vector>
#include <string>
#include <sstream>
#include <queue>
#include <algorithm>
#include <unordered_set>
#include <stdexcept>
#include <cctype>
#include <cstdlib>
using namespace std;

${nodeDefs.join('\n')}

${code}

struct __BmcVal {
    enum Kind { NIL, BOOL, NUM, DBL, STR, ARR } kind = NIL;
    bool b = false;
    long long i = 0;
    double d = 0.0;
    string s;
    vector<__BmcVal> arr;
};

struct __BmcJson {
    const string& src;
    size_t pos = 0;
    void ws() { while (pos < src.size() && isspace(static_cast<unsigned char>(src[pos]))) pos++; }
    bool atEnd() { ws(); return pos >= src.size(); }
    __BmcVal parse() {
        ws();
        if (pos >= src.size()) throw runtime_error("Unexpected end of JSON");
        char c = src[pos];
        if (c == '[') return parseArr();
        if (c == '"') return parseStr();
        if (src.compare(pos, 4, "true") == 0) { pos += 4; __BmcVal v; v.kind = __BmcVal::BOOL; v.b = true; return v; }
        if (src.compare(pos, 5, "false") == 0) { pos += 5; __BmcVal v; v.kind = __BmcVal::BOOL; v.b = false; return v; }
        if (src.compare(pos, 4, "null") == 0) { pos += 4; __BmcVal v; v.kind = __BmcVal::NIL; return v; }
        return parseNum();
    }
    __BmcVal parseArr() {
        pos++;
        __BmcVal v; v.kind = __BmcVal::ARR;
        ws();
        if (pos < src.size() && src[pos] == ']') { pos++; return v; }
        while (pos < src.size()) {
            v.arr.push_back(parse());
            ws();
            if (pos < src.size() && src[pos] == ',') { pos++; continue; }
            if (pos < src.size() && src[pos] == ']') { pos++; return v; }
            throw runtime_error("Expected ',' or ']' in JSON array");
        }
        throw runtime_error("Unterminated JSON array");
    }
    __BmcVal parseStr() {
        pos++;
        string out;
        while (pos < src.size()) {
            char c = src[pos++];
            if (c == '"') { __BmcVal v; v.kind = __BmcVal::STR; v.s = out; return v; }
            if (c == '\\\\' && pos < src.size()) {
                char n = src[pos++];
                if (n == 'n') out.push_back('\\n');
                else if (n == 'r') out.push_back('\\r');
                else if (n == 't') out.push_back('\\t');
                else out.push_back(n);
            } else {
                out.push_back(c);
            }
        }
        throw runtime_error("Unterminated JSON string");
    }
    __BmcVal parseNum() {
        size_t start = pos;
        if (src[pos] == '-') pos++;
        while (pos < src.size() && (isdigit(static_cast<unsigned char>(src[pos])) || src[pos] == '.' || src[pos] == 'e' || src[pos] == 'E' || src[pos] == '+' || src[pos] == '-')) {
            if ((src[pos] == '+' || src[pos] == '-') && pos > start && src[pos - 1] != 'e' && src[pos - 1] != 'E') break;
            pos++;
        }
        string sub = src.substr(start, pos - start);
        if (sub.empty()) throw runtime_error("Invalid JSON number");
        __BmcVal v;
        if (sub.find('.') != string::npos || sub.find('e') != string::npos || sub.find('E') != string::npos) {
            v.kind = __BmcVal::DBL; v.d = stod(sub);
        } else {
            v.kind = __BmcVal::NUM; v.i = stoll(sub);
        }
        return v;
    }
};

static vector<__BmcVal> __bmcParseArgs(const string& raw, const vector<string>& paramTypes) {
    vector<string> lines;
    istringstream iss(raw);
    string ln;
    while (getline(iss, ln)) {
        size_t a = ln.find_first_not_of(" \\t\\r");
        if (a != string::npos) {
            size_t b = ln.find_last_not_of(" \\t\\r");
            lines.push_back(ln.substr(a, b - a + 1));
        }
    }
    if (lines.size() == paramTypes.size() && !lines.empty()) {
        try {
            vector<__BmcVal> out;
            bool ok = true;
            for (const string& l : lines) {
                __BmcJson p{l};
                __BmcVal v = p.parse();
                if (!p.atEnd()) { ok = false; break; }
                out.push_back(move(v));
            }
            if (ok) return out;
        } catch (...) {}
    }
    if (lines.size() == 1 && paramTypes.size() > 1) {
        try {
            __BmcJson p{lines[0]};
            __BmcVal v = p.parse();
            if (p.atEnd() && v.kind == __BmcVal::ARR && v.arr.size() == paramTypes.size()) return v.arr;
        } catch (...) {}
    }
    vector<string> toks;
    {
        istringstream ts(raw);
        string tok;
        while (ts >> tok) toks.push_back(tok);
    }
    size_t idx = 0;
    vector<__BmcVal> args;
    for (size_t pI = 0; pI < paramTypes.size(); pI++) {
        const string& typ = paramTypes[pI];
        if (typ == "int") {
            __BmcVal v; v.kind = __BmcVal::NUM; v.i = stoll(toks[idx++]); args.push_back(v);
        } else if (typ == "float") {
            __BmcVal v; v.kind = __BmcVal::DBL; v.d = stod(toks[idx++]); args.push_back(v);
        } else if (typ == "bool") {
            string t = toks[idx++];
            for (char& ch : t) ch = static_cast<char>(tolower(static_cast<unsigned char>(ch)));
            __BmcVal v; v.kind = __BmcVal::BOOL; v.b = (t == "true" || t == "1" || t == "yes"); args.push_back(v);
        } else if (typ == "str") {
            __BmcVal v; v.kind = __BmcVal::STR; v.s = toks[idx++]; args.push_back(v);
        } else {
            size_t remScalar = 0;
            for (size_t j = pI + 1; j < paramTypes.size(); j++) {
                if (paramTypes[j] == "int" || paramTypes[j] == "float" || paramTypes[j] == "bool" || paramTypes[j] == "str") remScalar++;
            }
            size_t avail = (idx + remScalar <= toks.size()) ? (toks.size() - idx - remScalar) : 0;
            if (typ != "TreeNode" && avail >= 1) {
                try {
                    size_t parsedPos = 0;
                    long long maybeN = stoll(toks[idx], &parsedPos);
                    if (parsedPos == toks[idx].size() && maybeN >= 0 && static_cast<size_t>(maybeN) == avail - 1) {
                        idx++; avail--;
                    }
                } catch (...) {}
            }
            __BmcVal arrV; arrV.kind = __BmcVal::ARR;
            for (size_t k = 0; k < avail; k++) {
                string t = toks[idx++];
                __BmcVal el;
                if (typ == "TreeNode" && (t == "null" || t == "Null" || t == "none" || t == "None")) {
                    el.kind = __BmcVal::NIL;
                } else if (typ == "list[int]" || typ == "ListNode" || typ == "TreeNode") {
                    el.kind = __BmcVal::NUM; el.i = stoll(t);
                } else if (typ == "list[float]") {
                    el.kind = __BmcVal::DBL; el.d = stod(t);
                } else if (typ == "list[bool]") {
                    el.kind = __BmcVal::BOOL; el.b = (t == "true" || t == "1");
                } else {
                    el.kind = __BmcVal::STR; el.s = t;
                }
                arrV.arr.push_back(move(el));
            }
            args.push_back(move(arrV));
        }
    }
    return args;
}

static int __bmcAsI32(const __BmcVal& v) { return v.kind == __BmcVal::DBL ? static_cast<int>(v.d) : static_cast<int>(v.i); }
static long long __bmcAsI64(const __BmcVal& v) { return v.kind == __BmcVal::DBL ? static_cast<long long>(v.d) : v.i; }
static double __bmcAsF64(const __BmcVal& v) { return v.kind == __BmcVal::NUM ? static_cast<double>(v.i) : v.d; }
static bool __bmcAsBool(const __BmcVal& v) { return v.b; }
static string __bmcAsStr(const __BmcVal& v) { return v.s; }
static vector<int> __bmcToVecI32(const __BmcVal& v) { vector<int> r; for (auto& x : v.arr) r.push_back(__bmcAsI32(x)); return r; }
static vector<long long> __bmcToVecI64(const __BmcVal& v) { vector<long long> r; for (auto& x : v.arr) r.push_back(__bmcAsI64(x)); return r; }
static vector<double> __bmcToVecF64(const __BmcVal& v) { vector<double> r; for (auto& x : v.arr) r.push_back(__bmcAsF64(x)); return r; }
static vector<bool> __bmcToVecBool(const __BmcVal& v) { vector<bool> r; for (auto& x : v.arr) r.push_back(__bmcAsBool(x)); return r; }
static vector<string> __bmcToVecStr(const __BmcVal& v) { vector<string> r; for (auto& x : v.arr) r.push_back(x.s); return r; }
static vector<vector<int>> __bmcToVecVecI32(const __BmcVal& v) { vector<vector<int>> r; for (auto& x : v.arr) r.push_back(__bmcToVecI32(x)); return r; }
static vector<vector<long long>> __bmcToVecVecI64(const __BmcVal& v) { vector<vector<long long>> r; for (auto& x : v.arr) r.push_back(__bmcToVecI64(x)); return r; }
static vector<vector<string>> __bmcToVecVecStr(const __BmcVal& v) { vector<vector<string>> r; for (auto& x : v.arr) r.push_back(__bmcToVecStr(x)); return r; }

${
  needsListNode
    ? `static ListNode* __bmcToListNode(const __BmcVal& v) {
    ListNode dummy(0);
    ListNode* cur = &dummy;
    for (auto& x : v.arr) { cur->next = new ListNode(__bmcAsI32(x)); cur = cur->next; }
    return dummy.next;
}
static string __bmcPrintListNode(ListNode* head) {
    vector<string> items;
    unordered_set<ListNode*> seen;
    ListNode* cur = head;
    int steps = 0;
    while (cur != nullptr) {
        if (seen.count(cur) || steps > 100000) throw runtime_error("Cycle detected while reading linked list output");
        seen.insert(cur);
        items.push_back(to_string(cur->val));
        cur = cur->next;
        steps++;
    }
    string out = "[";
    for (size_t i = 0; i < items.size(); i++) { if (i) out += ","; out += items[i]; }
    return out + "]";
}`
    : ''
}

${
  needsTreeNode
    ? `static TreeNode* __bmcToTreeNode(const __BmcVal& v) {
    if (v.arr.empty() || v.arr[0].kind == __BmcVal::NIL) return nullptr;
    TreeNode* root = new TreeNode(__bmcAsI32(v.arr[0]));
    queue<TreeNode*> q;
    q.push(root);
    size_t i = 1;
    while (!q.empty() && i < v.arr.size()) {
        TreeNode* node = q.front(); q.pop();
        if (i < v.arr.size() && v.arr[i].kind != __BmcVal::NIL) { node->left = new TreeNode(__bmcAsI32(v.arr[i])); q.push(node->left); }
        i++;
        if (i < v.arr.size() && v.arr[i].kind != __BmcVal::NIL) { node->right = new TreeNode(__bmcAsI32(v.arr[i])); q.push(node->right); }
        i++;
    }
    return root;
}
static string __bmcPrintTreeNode(TreeNode* root) {
    if (!root) return "[]";
    vector<string> out;
    queue<TreeNode*> q;
    q.push(root);
    int steps = 0;
    while (!q.empty()) {
        TreeNode* node = q.front(); q.pop();
        steps++;
        if (steps > 200000) throw runtime_error("Tree output exceeded size limit or contains a cycle");
        if (!node) { out.push_back("null"); }
        else { out.push_back(to_string(node->val)); q.push(node->left); q.push(node->right); }
    }
    while (!out.empty() && out.back() == "null") out.pop_back();
    string res = "[";
    for (size_t i = 0; i < out.size(); i++) { if (i) res += ","; res += out[i]; }
    return res + "]";
}`
    : ''
}

static string __bmcEscapeStr(const string& s) {
    string o;
    o.push_back('"');
    for (char c : s) {
        if (c == '\\\\') { o.push_back('\\\\'); o.push_back('\\\\'); }
        else if (c == '"') { o.push_back('\\\\'); o.push_back('"'); }
        else if (c == '\\n') { o.push_back('\\\\'); o.push_back('n'); }
        else if (c == '\\r') { o.push_back('\\\\'); o.push_back('r'); }
        else if (c == '\\t') { o.push_back('\\\\'); o.push_back('t'); }
        else o.push_back(c);
    }
    o.push_back('"');
    return o;
}

static string __bmcPrintScalar(int x) { return to_string(x); }
static string __bmcPrintScalar(long long x) { return to_string(x); }
static string __bmcPrintScalar(double x) { ostringstream os; os << x; return os.str(); }
static string __bmcPrintScalar(const string& x) { return x; }

static string __bmcJsonElem(int x) { return to_string(x); }
static string __bmcJsonElem(long long x) { return to_string(x); }
static string __bmcJsonElem(double x) { ostringstream os; os << x; return os.str(); }
static string __bmcJsonElem(bool x) { return x ? "true" : "false"; }
static string __bmcJsonElem(const string& x) { return __bmcEscapeStr(x); }

static string __bmcPrintJson(bool val, bool) { return val ? "true" : "false"; }

template <typename T>
static string __bmcPrintJson(const vector<T>& v, bool anyOrder) {
    vector<string> items;
    items.reserve(v.size());
    for (size_t i = 0; i < v.size(); i++) items.push_back(__bmcJsonElem(v[i]));
    if (anyOrder) sort(items.begin(), items.end());
    string out = "[";
    for (size_t i = 0; i < items.size(); i++) { if (i) out += ","; out += items[i]; }
    return out + "]";
}

template <typename T>
static string __bmcPrintJson(const vector<vector<T>>& v, bool anyOrder) {
    vector<string> rows;
    rows.reserve(v.size());
    for (const auto& r : v) rows.push_back(__bmcPrintJson(r, anyOrder));
    if (anyOrder) sort(rows.begin(), rows.end());
    string out = "[";
    for (size_t i = 0; i < rows.size(); i++) { if (i) out += ","; out += rows[i]; }
    return out + "]";
}

int main() {
    ios::sync_with_stdio(false);
    cin.tie(nullptr);
    ostringstream buf;
    buf << cin.rdbuf();
    vector<string> paramTypes = {${paramTypesCpp}};
    vector<__BmcVal> rawArgs = __bmcParseArgs(buf.str(), paramTypes);
${argDecls.join('\n')}
${execBlock}
    return 0;
}
`;

  return { supported: true, wrappedCode };
}

// ============================================================================
// 3. JAVASCRIPT (NODE.JS) LEETCODE DRIVER
// ============================================================================

export function buildJsLeetCodeDriver(
  code: string,
  signature: MethodSignature
): DriverBuildResult {
  const validated = validateSignatureCommon(signature);
  if (!validated.ok) {
    return { supported: false, wrappedCode: '', unsupportedReason: validated.reason };
  }

  const { params, returnType } = validated;
  const needsListNode =
    params.some((p) => p.type === 'ListNode') || returnType === 'ListNode';
  const needsTreeNode =
    params.some((p) => p.type === 'TreeNode') || returnType === 'TreeNode';

  const nodeDefs: string[] = [];
  if (needsListNode && !/\b(?:class|function)\s+ListNode\b/.test(code)) {
    nodeDefs.push(
      'class ListNode { constructor(val = 0, next = null) { this.val = val; this.next = next; } }'
    );
  }
  if (needsTreeNode && !/\b(?:class|function)\s+TreeNode\b/.test(code)) {
    nodeDefs.push(
      'class TreeNode { constructor(val = 0, left = null, right = null) { this.val = val; this.left = left; this.right = right; } }'
    );
  }

  const paramTypesJson = JSON.stringify(params.map((p) => p.type));
  const methodCall = signature.className
    ? `new ${signature.className}().${signature.methodName}(...args)`
    : `${signature.methodName}(...args)`;

  const wrappedCode = `${nodeDefs.join('\n')}

${code}

function __bmcToListNode(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return null;
  const dummy = new ListNode(0);
  let cur = dummy;
  for (const v of arr) {
    cur.next = new ListNode(Number(v));
    cur = cur.next;
  }
  return dummy.next;
}

function __bmcFromListNode(head) {
  const out = [];
  const seen = new Set();
  let cur = head;
  let steps = 0;
  while (cur !== null && cur !== undefined) {
    if (seen.has(cur) || steps > 100000) {
      throw new Error('Cycle detected while reading linked list output');
    }
    seen.add(cur);
    out.push(cur.val);
    cur = cur.next;
    steps++;
  }
  return out;
}

function __bmcToTreeNode(arr) {
  if (!Array.isArray(arr) || arr.length === 0 || arr[0] === null) return null;
  const root = new TreeNode(Number(arr[0]));
  const q = [root];
  let qi = 0;
  let i = 1;
  while (qi < q.length && i < arr.length) {
    const node = q[qi++];
    if (i < arr.length && arr[i] !== null && arr[i] !== undefined) {
      node.left = new TreeNode(Number(arr[i]));
      q.push(node.left);
    }
    i++;
    if (i < arr.length && arr[i] !== null && arr[i] !== undefined) {
      node.right = new TreeNode(Number(arr[i]));
      q.push(node.right);
    }
    i++;
  }
  return root;
}

function __bmcFromTreeNode(root) {
  if (root === null || root === undefined) return [];
  const out = [];
  const q = [root];
  let qi = 0;
  let steps = 0;
  while (qi < q.length) {
    const node = q[qi++];
    steps++;
    if (steps > 200000) {
      throw new Error('Tree output exceeded size limit or contains a cycle');
    }
    if (node === null || node === undefined) {
      out.push(null);
    } else {
      out.push(node.val);
      q.push(node.left ?? null);
      q.push(node.right ?? null);
    }
  }
  while (out.length > 0 && out[out.length - 1] === null) out.pop();
  return out;
}

function __bmcCastValue(val, typ) {
  if (typ === 'int') return Math.trunc(Number(val));
  if (typ === 'float') return Number(val);
  if (typ === 'bool') {
    if (typeof val === 'boolean') return val;
    if (typeof val === 'string') return ['true', '1', 'yes'].includes(val.trim().toLowerCase());
    return Boolean(Number(val));
  }
  if (typ === 'str') return String(val);
  if (typ === 'list[int]') return val.map((x) => Math.trunc(Number(x)));
  if (typ === 'list[float]') return val.map((x) => Number(x));
  if (typ === 'list[bool]') return val.map((x) => Boolean(x));
  if (typ === 'list[str]') return val.map((x) => String(x));
  if (typ === 'list[list[int]]') return val.map((r) => r.map((y) => Math.trunc(Number(y))));
  if (typ === 'list[list[str]]') return val.map((r) => r.map((y) => String(y)));
  if (typ === 'ListNode') return __bmcToListNode(val);
  if (typ === 'TreeNode') return __bmcToTreeNode(val);
  throw new Error('Unsupported type: ' + typ);
}

function __bmcParseArgs(rawStdin, paramTypes) {
  const lines = rawStdin.split(/\\r?\\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === paramTypes.length && lines.length > 0) {
    try {
      const parsed = lines.map((l) => JSON.parse(l));
      return parsed.map((v, i) => __bmcCastValue(v, paramTypes[i]));
    } catch {}
  }
  if (lines.length === 1 && paramTypes.length > 1) {
    try {
      const arr = JSON.parse(lines[0]);
      if (Array.isArray(arr) && arr.length === paramTypes.length) {
        return arr.map((v, i) => __bmcCastValue(v, paramTypes[i]));
      }
    } catch {}
  }

  const tokens = rawStdin.trim() ? rawStdin.trim().split(/\\s+/) : [];
  let idx = 0;
  const args = [];
  for (let pI = 0; pI < paramTypes.length; pI++) {
    const typ = paramTypes[pI];
    if (['int', 'float', 'bool', 'str'].includes(typ)) {
      if (idx >= tokens.length) throw new Error('Missing token for argument #' + (pI + 1));
      args.push(__bmcCastValue(tokens[idx++], typ));
    } else {
      let remScalar = 0;
      for (let j = pI + 1; j < paramTypes.length; j++) {
        if (['int', 'float', 'bool', 'str'].includes(paramTypes[j])) remScalar++;
      }
      let avail = Math.max(0, tokens.length - idx - remScalar);
      if (typ === 'TreeNode') {
        const vals = tokens.slice(idx, idx + avail).map((t) =>
          t.toLowerCase() === 'null' || t.toLowerCase() === 'none' ? null : Math.trunc(Number(t))
        );
        idx += avail;
        args.push(__bmcToTreeNode(vals));
      } else {
        if (avail >= 1 && /^-?\\d+$/.test(tokens[idx])) {
          const maybeN = Number(tokens[idx]);
          if (maybeN >= 0 && maybeN === avail - 1) {
            idx++;
            avail--;
          }
        }
        const rawList = tokens.slice(idx, idx + avail);
        idx += avail;
        if (typ === 'ListNode') args.push(__bmcToListNode(rawList.map((x) => Math.trunc(Number(x)))));
        else args.push(__bmcCastValue(rawList, typ));
      }
    }
  }
  return args;
}

function __bmcCanonicalize(value, typ, anyOrder) {
  if (typ === 'ListNode') { value = __bmcFromListNode(value); typ = 'list[int]'; }
  else if (typ === 'TreeNode') { value = __bmcFromTreeNode(value); typ = 'list[int]'; }

  if (anyOrder && Array.isArray(value)) {
    const norm = value.map((item) =>
      Array.isArray(item)
        ? [...item].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
        : item
    );
    value = [...norm].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }

  if (typ === 'int' || typ === 'float' || typ === 'str') return String(value);
  return JSON.stringify(value);
}

(function __bmcDriverMain() {
  const __bmcFs = require('fs');
  const paramTypes = ${paramTypesJson};
  const returnType = ${JSON.stringify(returnType)};
  const inPlaceIdx = ${JSON.stringify(signature.inPlaceParamIndex)};
  const anyOrder = ${JSON.stringify(Boolean(signature.anyOrder))};
  const rawStdin = __bmcFs.readFileSync(0, 'utf8');
  const args = __bmcParseArgs(rawStdin, paramTypes);
  const ret = ${methodCall};
  if (returnType === 'void') {
    console.log(__bmcCanonicalize(args[inPlaceIdx], paramTypes[inPlaceIdx], anyOrder));
  } else {
    console.log(__bmcCanonicalize(ret, returnType, anyOrder));
  }
})();
`;

  return { supported: true, wrappedCode };
}

// ============================================================================
// 4. PYTHON LEETCODE DRIVER
// ============================================================================

export function buildPythonLeetCodeDriver(
  code: string,
  signature: MethodSignature
): DriverBuildResult {
  const validated = validateSignatureCommon(signature);
  if (!validated.ok) {
    return { supported: false, wrappedCode: '', unsupportedReason: validated.reason };
  }

  const { params, returnType } = validated;
  const needsListNode =
    params.some((p) => p.type === 'ListNode') || returnType === 'ListNode';
  const needsTreeNode =
    params.some((p) => p.type === 'TreeNode') || returnType === 'TreeNode';

  const paramTypesJson = JSON.stringify(params.map((p) => p.type));
  const classNamePy = signature.className ? JSON.stringify(signature.className) : 'None';
  const methodNamePy = JSON.stringify(signature.methodName);
  const returnTypePy = JSON.stringify(returnType);
  const inPlaceIdxPy =
    signature.inPlaceParamIndex === null ? 'None' : String(signature.inPlaceParamIndex);
  const anyOrderPy = signature.anyOrder ? 'True' : 'False';

  const preludeLines = [
    'from typing import List, Optional, Tuple, Dict, Set',
    'import collections, heapq, bisect, math, itertools, functools, json, sys',
  ];

  if (needsListNode && !/\bclass\s+ListNode\b/.test(code)) {
    preludeLines.push(
      'class ListNode:',
      '    def __init__(self, val=0, next=None):',
      '        self.val = val',
      '        self.next = next'
    );
  }
  if (needsTreeNode && !/\bclass\s+TreeNode\b/.test(code)) {
    preludeLines.push(
      'class TreeNode:',
      '    def __init__(self, val=0, left=None, right=None):',
      '        self.val = val',
      '        self.left = left',
      '        self.right = right'
    );
  }

  const driverFooter = `
def __bmc_to_list_node(arr):
    if not arr:
        return None
    dummy = ListNode(0)
    cur = dummy
    for v in arr:
        cur.next = ListNode(v)
        cur = cur.next
    return dummy.next

def __bmc_from_list_node(head):
    out = []
    seen = set()
    cur = head
    steps = 0
    while cur is not None:
        oid = id(cur)
        if oid in seen or steps > 100000:
            raise RuntimeError("Cycle detected while reading linked list output")
        seen.add(oid)
        out.append(cur.val)
        cur = cur.next
        steps += 1
    return out

def __bmc_to_tree_node(arr):
    if not arr or arr[0] is None:
        return None
    root = TreeNode(arr[0])
    q = collections.deque([root])
    i = 1
    while q and i < len(arr):
        node = q.popleft()
        if i < len(arr) and arr[i] is not None:
            node.left = TreeNode(arr[i])
            q.append(node.left)
        i += 1
        if i < len(arr) and arr[i] is not None:
            node.right = TreeNode(arr[i])
            q.append(node.right)
        i += 1
    return root

def __bmc_from_tree_node(root):
    if root is None:
        return []
    out = []
    q = collections.deque([root])
    steps = 0
    while q:
        node = q.popleft()
        steps += 1
        if steps > 200000:
            raise RuntimeError("Tree output exceeded size limit or contains a cycle")
        if node is None:
            out.append(None)
        else:
            out.append(node.val)
            q.append(node.left)
            q.append(node.right)
    while out and out[-1] is None:
        out.pop()
    return out

def __bmc_cast_value(val, typ):
    if typ == "int":
        return int(val)
    if typ == "float":
        return float(val)
    if typ == "bool":
        if isinstance(val, bool):
            return val
        if isinstance(val, str):
            return val.strip().lower() in ("true", "1", "yes")
        return bool(int(val))
    if typ == "str":
        return str(val)
    if typ == "list[int]":
        return [int(x) for x in val]
    if typ == "list[float]":
        return [float(x) for x in val]
    if typ == "list[bool]":
        return [bool(x) for x in val]
    if typ == "list[str]":
        return [str(x) for x in val]
    if typ == "list[list[int]]":
        return [[int(y) for y in row] for row in val]
    if typ == "list[list[str]]":
        return [[str(y) for y in row] for row in val]
    if typ == "ListNode":
        return __bmc_to_list_node(val)
    if typ == "TreeNode":
        return __bmc_to_tree_node(val)
    raise ValueError(f"Unsupported type: {typ}")

def __bmc_parse_args(raw_stdin, param_types):
    lines = [ln.strip() for ln in raw_stdin.splitlines() if ln.strip() != ""]
    if len(lines) == len(param_types):
        try:
            parsed_json = [json.loads(ln) for ln in lines]
            return [__bmc_cast_value(v, t) for v, t in zip(parsed_json, param_types)]
        except Exception:
            pass
    if len(lines) == 1 and len(param_types) > 1:
        try:
            arr = json.loads(lines[0])
            if isinstance(arr, list) and len(arr) == len(param_types):
                return [__bmc_cast_value(v, t) for v, t in zip(arr, param_types)]
        except Exception:
            pass

    tokens = raw_stdin.split()
    idx = 0
    args = []
    for p_i, typ in enumerate(param_types):
        if typ in ("int", "float", "bool", "str"):
            if idx >= len(tokens):
                raise ValueError(f"Missing token for parameter #{p_i + 1} ({typ})")
            args.append(__bmc_cast_value(tokens[idx], typ))
            idx += 1
        elif typ.startswith("list[") or typ in ("ListNode", "TreeNode"):
            remaining_scalar_params = sum(
                1 for t in param_types[p_i + 1 :] if t in ("int", "float", "bool", "str")
            )
            avail = len(tokens) - idx - remaining_scalar_params
            if avail < 0:
                avail = 0
            elem_type = (
                "int" if typ in ("list[int]", "ListNode")
                else "float" if typ == "list[float]"
                else "bool" if typ == "list[bool]"
                else "str" if typ == "list[str]"
                else None
            )
            if elem_type is None and typ != "TreeNode":
                raise ValueError(f"JSON format required for nested input type {typ}")
            if typ == "TreeNode":
                slice_vals = [None if tok.lower() in ("null", "none") else int(tok) for tok in tokens[idx : idx + avail]]
                idx += avail
                args.append(__bmc_to_tree_node(slice_vals))
            else:
                if avail >= 1 and elem_type in ("int", "float", "bool", "str"):
                    try:
                        maybe_n = int(tokens[idx])
                        if maybe_n >= 0 and maybe_n == avail - 1:
                            idx += 1
                            avail -= 1
                    except Exception:
                        pass
                raw_list = tokens[idx : idx + avail]
                idx += avail
                if typ == "ListNode":
                    args.append(__bmc_to_list_node([int(x) for x in raw_list]))
                else:
                    args.append(__bmc_cast_value(raw_list, typ))
        else:
            raise ValueError(f"Unsupported type: {typ}")
    return args

def __bmc_canonicalize(value, typ, any_order):
    if typ == "ListNode":
        value = __bmc_from_list_node(value)
        typ = "list[int]"
    elif typ == "TreeNode":
        value = __bmc_from_tree_node(value)
        typ = "list[int]"

    if any_order and isinstance(value, list):
        norm_items = []
        for item in value:
            if isinstance(item, list):
                norm_items.append(sorted(item, key=lambda x: json.dumps(x)))
            else:
                norm_items.append(item)
        value = sorted(norm_items, key=lambda x: json.dumps(x))

    if typ in ("int", "float", "str"):
        return str(value)
    return json.dumps(value, separators=(",", ":"))

def __bmc_driver_main():
    param_types = ${paramTypesJson}
    class_name = ${classNamePy}
    method_name = ${methodNamePy}
    return_type = ${returnTypePy}
    in_place_idx = ${inPlaceIdxPy}
    any_order = ${anyOrderPy}

    raw_stdin = sys.stdin.read()
    args = __bmc_parse_args(raw_stdin, param_types)

    if class_name and class_name in globals():
        fn = getattr(globals()[class_name](), method_name)
    elif method_name in globals():
        fn = globals()[method_name]
    elif "Solution" in globals() and hasattr(globals()["Solution"], method_name):
        fn = getattr(globals()["Solution"](), method_name)
    else:
        raise NameError(f"Could not find method {method_name}")

    ret = fn(*args)
    if return_type == "void":
        target_val = args[in_place_idx]
        target_type = param_types[in_place_idx]
        print(__bmc_canonicalize(target_val, target_type, any_order))
    else:
        print(__bmc_canonicalize(ret, return_type, any_order))

if __name__ == "__main__":
    __bmc_driver_main()
`;

  return {
    supported: true,
    wrappedCode: `${preludeLines.join('\n')}\n\n${code}\n\n${driverFooter}`,
  };
}

const DRIVER_BUILDERS: Record<SupportedLanguage, LanguageDriverBuilder> = {
  java: {
    language: 'java',
    wrapLeetCodeCode: buildJavaLeetCodeDriver,
  },
  cpp: {
    language: 'cpp',
    wrapLeetCodeCode: buildCppLeetCodeDriver,
  },
  javascript: {
    language: 'javascript',
    wrapLeetCodeCode: buildJsLeetCodeDriver,
  },
  python: {
    language: 'python',
    wrapLeetCodeCode: buildPythonLeetCodeDriver,
  },
};

export function buildLeetCodeDriver(
  code: string,
  lang: SupportedLanguage,
  signature: MethodSignature
): DriverBuildResult {
  return DRIVER_BUILDERS[lang].wrapLeetCodeCode(code, signature);
}
