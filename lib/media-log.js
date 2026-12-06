/** Sanitize dependency diagnostics before exposing them through jobs and tools. */
export function cleanMediaLog(text, truncated = false) {
    // Redact URL userinfo with or without a password (https://TOKEN@host). A truncated authority may end before ':' or '@'; redact the ambiguous tail.
    const line = text
        .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
        .replace(truncated ? /(https?:\/\/)(?:[^\s/@]+:[^\s/@]*@|[^\s/?#@:]+@|[^\s/?#@]*$)/gi : /(https?:\/\/)(?:[^\s/@]+:[^\s/@]*|[^\s/?#@:]+)@/gi, '$1[redacted]@')
        .replace(/([?&](?:key|api[_-]?key|(?:access[_-]?|refresh[_-]?)?token|password|authorization)=)[^&#\s"'<>]*/gi, '$1[redacted]')
        .replace(/\b((?:(?:access[_-]?|refresh[_-]?)?token|password|authorization|(?:x-)?api[_-]?key)["']?\s*[:=]\s*)(?!\[redacted\])("(?:\\.|[^"\\])*(?:"|\\?$)|'(?:\\.|[^'\\])*(?:'|\\?$)|(?:Bearer|Basic)\s+[^\s,;}\]"'&]+|[^\s,;}\]"'&]+)/gi, (_match, prefix, value) => {
        const quote = value[0] === '"' || value[0] === "'" ? value[0] : '';
        return prefix + quote + '[redacted]' + quote;
    })
        .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[redacted]');
    const suffix = ' … [日志已截断]';
    return truncated || line.length > 1600 ? line.slice(0, 1600 - suffix.length) + suffix : line;
}
