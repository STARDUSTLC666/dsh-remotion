/** Sanitize dependency diagnostics before exposing them through jobs and tools. */
export function cleanMediaLog(text) {
    return text
        .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
        .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[redacted]@')
        .replace(/([?&](?:key|api[_-]?key|(?:access[_-]?|refresh[_-]?)?token|password|authorization)=)[^&#\s"'<>]*/gi, '$1[redacted]')
        .replace(/\b((?:(?:access[_-]?|refresh[_-]?)?token|password|authorization|(?:x-)?api[_-]?key)["']?\s*[:=]\s*)(?!\[redacted\])("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:Bearer|Basic)\s+[^\s,;}\]"'&]+|[^\s,;}\]"'&]+)/gi, (_match, prefix, value) => {
        const quote = value[0] === '"' || value[0] === "'" ? value[0] : '';
        return prefix + quote + '[redacted]' + quote;
    })
        .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[redacted]')
        .slice(0, 1600);
}
