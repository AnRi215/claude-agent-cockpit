import { describe, expect, it } from "vitest";
import { LANGS, dictionary, isLang, langFromNavigator, resolveLang, translate } from "../../web/src/i18n";
import { OTHER_KEYS, SHORTCUTS } from "../../web/src/shortcuts";

describe("default language", () => {
  it("picks German for any de locale", () => {
    for (const nav of ["de", "de-DE", "de-AT", "de-CH", "DE-de", " de-LU"]) expect(langFromNavigator(nav), nav).toBe("de");
  });

  it("picks English for everything else", () => {
    for (const nav of ["en", "en-US", "en-GB", "fr-FR", "nl", "da-DK", "", undefined, null]) expect(langFromNavigator(nav), String(nav)).toBe("en");
  });

  it("a stored choice wins over the browser language", () => {
    expect(resolveLang("en", "de-DE")).toBe("en");
    expect(resolveLang("de", "en-US")).toBe("de");
  });

  it("ignores missing or invalid stored values", () => {
    expect(resolveLang(null, "de-DE")).toBe("de");
    expect(resolveLang(undefined, "en-US")).toBe("en");
    expect(resolveLang("fr", "de")).toBe("de");
    expect(resolveLang("", "fr")).toBe("en");
    expect(isLang("DE")).toBe(false);
  });
});

describe("dictionaries", () => {
  it("have the same keys and no empty texts", () => {
    const keys = Object.keys(dictionary("de")).sort();
    for (const lang of LANGS) {
      expect(Object.keys(dictionary(lang)).sort(), lang).toEqual(keys);
      for (const [key, text] of Object.entries(dictionary(lang))) expect(text.trim(), `${lang} ${key}`).not.toBe("");
    }
  });

  it("fills placeholders and keeps unknown ones", () => {
    expect(translate("de", "app.allMinimized", { n: 3 })).toBe("Alle 3 aktiven Agents sind minimiert – die Reiter stehen am rechten Rand.");
    expect(translate("en", "header.keyHint", { label: "Help", key: "h" })).toBe("Help (key h)");
    expect(translate("en", "header.keyHint", { label: "Help" })).toBe("Help (key {key})");
  });

  it("covers every shortcut label, including keys hidden from the header", () => {
    expect(SHORTCUTS.map((s) => s.keys[0])).toEqual(["a", "z", "1", "m", "c", "v", "e", "f", "h"]);
    for (const lang of LANGS) {
      for (const s of SHORTCUTS) expect(translate(lang, s.label)).not.toBe("");
      for (const k of OTHER_KEYS) expect(translate(lang, k.label)).not.toBe("");
    }
    expect(translate("de", "app.noActive")).toBe("Keine aktiven Agents.");
    expect(translate("de", "header.auto")).toBe("Automatisch");
  });
});
