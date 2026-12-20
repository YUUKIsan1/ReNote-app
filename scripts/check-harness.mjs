import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
export function contrastRatio(first, second) {
  function luminance(hex) {
    if (!/^#[\da-f]{6}$/i.test(hex)) throw new Error(`contrast check requires an opaque six-digit hex color: ${hex}`);
    const channels = hex.slice(1).match(/../g).map((pair) => {
      const value = parseInt(pair, 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  }
  const values = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

export function checkTokens(tokens, css) {
  // This gate covers unconditional :root/@theme declarations, not the CSS cascade.
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const topLevelBraces = new Set();
  let depth = 0;
  for (const token of source.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[{}]/g)) {
    if (token[0] === "{") { if (depth === 0) topLevelBraces.add(token.index); depth++; }
    else if (token[0] === "}") depth--;
  }
  const blocks = [...source.matchAll(/(?:^|\n)\s*(?:@theme(?:\s+(?:inline|static))?|:root)\s*\{([^{}]*)\}/g)]
    .filter((match) => topLevelBraces.has(match.index + match[0].indexOf("{")))
    .map((match) => match[1]).join("\n");
  const variables = new Map([...blocks.matchAll(/(--[\w-]+)\s*:\s*([^;{}]+);/g)].map((match) => [match[1], match[2].trim()]));
  const normalize = (value) => String(value).toLowerCase().replace(/\s+/g, "");
  const errors = [];
  for (const [name, cssVar] of [["base", "--color-brand"], ["foreground", "--color-brand-foreground"]]) {
    if (tokens.color?.brand?.[name]?.cssVar !== cssVar) errors.push(`color.brand.${name}: must map to ${cssVar}`);
  }
  function visit(object, path) {
    if (!object || typeof object !== "object") return;
    if ("cssVar" in object) {
      const actual = variables.get(object.cssVar);
      if (actual === undefined) errors.push(`${path}: CSS variable ${object.cssVar} does not exist in globals.css`);
      else if (normalize(actual) !== normalize(object.value)) errors.push(`${path}: ${object.cssVar} differs (${object.value} vs ${actual})`);
    }
    for (const [key, value] of Object.entries(object)) if (typeof value === "object") visit(value, `${path}.${key}`);
  }
  visit(tokens.color, "color");
  try {
    const ratio = contrastRatio(tokens.color?.brand?.base?.value, tokens.color?.brand?.foreground?.value);
    if (ratio < 4.5) errors.push(`brand foreground contrast ${ratio.toFixed(2)}:1 is below 4.5:1`);
  } catch (error) {
    errors.push(error.message);
  }
  return errors;
}

export function checkPrimaryButton(button, metadata) {
  const errors = [];
  const contained = button.variants?.contained;
  if (contained?.tokenRefs?.text !== "color.brand.foreground") errors.push("button.contained must reference color.brand.foreground");
  const sample = button.htmlSample?.contained?.replace(/<!--[\s\S]*?-->/g, "");
  const buttonTag = sample?.match(/<button\b[^>]*>/i)?.[0];
  const sampleClasses = buttonTag?.match(/\bclass\s*=\s*(["'])(.*?)\1/i)?.[2];
  for (const [name, classes] of [["tailwind", contained?.tailwind], ["htmlSample", sampleClasses]]) {
    const utilities = typeof classes === "string" ? classes.split(/\s+/) : [];
    const textColors = utilities.filter((value) => value.startsWith("text-") && !/^text-(?:xs|sm|base|lg|xl|[2-9]xl|left|center|right|justify|start|end|wrap|nowrap|balance|pretty)$/.test(value));
    if (!utilities.includes("bg-brand") || textColors.length !== 1 || textColors[0] !== "text-brand-foreground") errors.push(`button.contained.${name} must use bg-brand and the unmodified brand foreground`);
  }
  const generated = metadata.components?.find((component) => component.id === "button");
  if (generated?.variants?.find((variant) => variant.name === "contained")?.tailwind !== contained?.tailwind || generated?.htmlSample?.contained !== button.htmlSample?.contained) errors.push("metadata/components.json has a stale button; run the melta design build");
  return errors;
}

export function checkHarness(root) {
  const errors = [];
  try {
    const readJson = (path) => JSON.parse(readFileSync(join(root, path), "utf8"));
    const tokens = readJson("melta-ui/design/contracts/tokens.json");
    errors.push(...checkTokens(tokens, readFileSync(join(root, "frontend/src/app/globals.css"), "utf8")));
    errors.push(...checkPrimaryButton(readJson("melta-ui/design/contracts/components/button.contract.json"), readJson("melta-ui/metadata/components.json")));
  } catch (error) {
    errors.push(`design contracts could not be checked: ${error.message}`);
  }
  return errors;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = checkHarness(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
  for (const error of errors) console.error(`[harness] ERROR: ${error}`);
  if (errors.length) process.exitCode = 1;
  else console.log("[harness] ReNote tokens and primary button contracts passed");
}
