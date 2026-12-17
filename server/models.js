// Human-readable model names and a recommended default.
// Recommendations for local models favour families with reliable tool calling
// that fit comfortably in 8 GB of RAM.
const FAMILY_NAMES = {
  qwen3: "Qwen 3",
  "qwen2.5": "Qwen 2.5",
  qwen2: "Qwen 2",
  "llama3.3": "Llama 3.3",
  "llama3.2": "Llama 3.2",
  "llama3.1": "Llama 3.1",
  llama3: "Llama 3",
  mistral: "Mistral",
  "mistral-nemo": "Mistral Nemo",
  gemma3: "Gemma 3",
  gemma2: "Gemma 2",
  phi4: "Phi-4",
  "phi4-mini": "Phi-4 mini",
  "gpt-oss": "gpt-oss",
  deepseek: "DeepSeek",
  "deepseek-r1": "DeepSeek R1",
};
const TOOL_FAMILIES = ["qwen3", "qwen2.5", "llama3.1", "llama3.2", "llama3.3", "mistral", "mistral-nemo", "phi4-mini", "gpt-oss"];
const pretty = (s) => s.replace(/(^|[-_ ])([a-z])/g, (m, sep, c) => (sep ? " " : "") + c.toUpperCase());

export function ollamaLabel(model) {
  const [base, tag = "latest"] = model.id.split(":");
  const family = FAMILY_NAMES[base] || pretty(base);
  const size = model.params || (/^\d+(\.\d+)?[bm]$/i.test(tag) ? tag.toUpperCase() : "");
  const gb = model.size ? ` · ${(model.size / 1e9).toFixed(1)} GB` : "";
  return `${family}${size ? " " + size : tag !== "latest" ? " " + tag : ""}${gb}`;
}

export function describeModels(provider, models) {
  if (provider === "ollama") {
    const list = models.map((m) =>
      typeof m === "string" ? { id: m } : { id: m.name || m.id, size: m.size, params: m.details?.parameter_size },
    );
    const fits = (m) => !m.size || m.size <= 5.5e9;
    const pick =
      list
        .filter((m) => TOOL_FAMILIES.includes(m.id.split(":")[0]) && fits(m))
        .sort((a, b) => (a.size || 0) - (b.size || 0))[0] ||
      list.filter(fits).sort((a, b) => (a.size || 0) - (b.size || 0))[0] ||
      list[0];
    return list.map((m) => ({
      id: m.id,
      name: ollamaLabel(m),
      local: true,
      recommended: m === pick,
      large: Boolean(m.size && m.size > 5.5e9),
    }));
  }
  const pick = models.find((m) => m.id === "gpt-6-luna") || models[0];
  return models.map((m) => ({ ...m, recommended: m === pick }));
}
