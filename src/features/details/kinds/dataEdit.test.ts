import { describe, expect, it } from "vitest";
import type { KubeObject } from "../../../api";
import { base64Utf8, changesOf, dataPatch, initialEntries, keyProblem, keyProblems, type DataEntry } from "./dataEdit";

describe("data editing", () => {
  it("checks a new key by the API server's rule for ConfigMap and Secret keys", () => {
    expect(keyProblem("app.conf", [])).toBeNull();
    expect(keyProblem("A_b-1.x", [])).toBeNull();
    expect(keyProblem("", [])).toBe("empty");
    expect(keyProblem("a".repeat(254), [])).toBe("tooLong");
    expect(keyProblem("a".repeat(253), [])).toBeNull();
    expect(keyProblem("a b", [])).toBe("characters");
    expect(keyProblem("a/b", [])).toBe("characters");
    expect(keyProblem(".", [])).toBe("dots");
    expect(keyProblem("..", [])).toBe("dots");
    expect(keyProblem("..data", [])).toBe("dots");
    expect(keyProblem(".hidden", [])).toBeNull();
    expect(keyProblem("x", ["x"])).toBe("duplicate");
  });

  it("finds a duplicate between two added keys, and frees the name of a removed one", () => {
    const entries: DataEntry[] = [
      { id: 0, original: "a", key: "a", removed: true },
      { id: 1, key: "a", value: "", removed: false },
      { id: 2, key: "b", value: "", removed: false },
      { id: 3, key: "b", value: "", removed: false },
    ];
    expect([...keyProblems(entries)]).toEqual([[3, "duplicate"]]);
  });

  it("encodes text as UTF-8 base64, large values included", () => {
    expect(base64Utf8("abc")).toBe("YWJj");
    expect(base64Utf8("é")).toBe("w6k=");
    const large = "x".repeat(200_000);
    expect(atob(base64Utf8(large))).toBe(large);
  });

  it("sends only what changed, a Secret's unread values never", () => {
    const secret: KubeObject = { apiVersion: "v1", kind: "Secret", metadata: { name: "s" }, data: { a: "", b: "", c: "" } };
    const entries = initialEntries("secret", secret);
    expect(entries.every((e) => e.value === undefined)).toBe(true);
    // `a` read and changed, `b` read and left alone, `c` never read.
    entries[0] = { ...entries[0]!, stored: "1", value: "2" };
    entries[1] = { ...entries[1]!, stored: "x", value: "x" };
    expect(changesOf(entries)).toEqual({ added: [], changed: ["a"], removed: [] });
    expect(dataPatch("secret", entries, "7")).toEqual({ metadata: { resourceVersion: "7" }, data: { a: "Mg==" } });
  });
});
