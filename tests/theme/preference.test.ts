/**
 * tests/theme/preference.test.ts
 *
 * Unit tests for the theme preference resolver in src/lib/theme.ts.
 * These run in Node and do not require a browser environment.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  parsePreference,
  resolveTheme,
  THEME_STORAGE_KEY,
  THEME_COLOR,
} from "../../src/lib/theme.js";

describe("parsePreference", () => {
  it('returns "light" for the string "light"', () => {
    assert.equal(parsePreference("light"), "light");
  });

  it('returns "dark" for the string "dark"', () => {
    assert.equal(parsePreference("dark"), "dark");
  });

  it('returns "system" for the string "system"', () => {
    assert.equal(parsePreference("system"), "system");
  });

  it('returns "system" for null (key absent in localStorage)', () => {
    assert.equal(parsePreference(null), "system");
  });

  it('returns "system" for undefined', () => {
    assert.equal(parsePreference(undefined), "system");
  });

  it('returns "system" for an empty string', () => {
    assert.equal(parsePreference(""), "system");
  });

  it('returns "system" for an arbitrary invalid string', () => {
    assert.equal(parsePreference("auto"), "system");
  });

  it("returns \"system\" for a number", () => {
    assert.equal(parsePreference(42), "system");
  });
});

describe("resolveTheme", () => {
  it('resolves "light" preference to "light" regardless of OS', () => {
    assert.equal(resolveTheme("light", false), "light");
    assert.equal(resolveTheme("light", true), "light");
  });

  it('resolves "dark" preference to "dark" regardless of OS', () => {
    assert.equal(resolveTheme("dark", false), "dark");
    assert.equal(resolveTheme("dark", true), "dark");
  });

  it('resolves "system" to "dark" when the OS prefers dark', () => {
    assert.equal(resolveTheme("system", true), "dark");
  });

  it('resolves "system" to "light" when the OS prefers light', () => {
    assert.equal(resolveTheme("system", false), "light");
  });
});

describe("constants", () => {
  it("THEME_STORAGE_KEY is the string 'theme'", () => {
    assert.equal(THEME_STORAGE_KEY, "theme");
  });

  it("THEME_COLOR has valid hex values for light and dark", () => {
    assert.match(THEME_COLOR.light, /^#[0-9a-f]{6}$/i);
    assert.match(THEME_COLOR.dark, /^#[0-9a-f]{6}$/i);
  });

  it("THEME_COLOR light is the light paper colour", () => {
    assert.equal(THEME_COLOR.light, "#f7f4ef");
  });

  it("THEME_COLOR dark is the dark paper colour", () => {
    assert.equal(THEME_COLOR.dark, "#1c1917");
  });
});
