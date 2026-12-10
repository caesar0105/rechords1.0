/**
 * The slice of declarativeNetRequest the extension's rules use (lib/rules.ts,
 * lib/lyricsFetch.ts), applied to the requests proxyFetch.ts sends through the server: request
 * header `modifyHeaders` rules matched by `urlFilter`, `initiatorDomains`,
 * `tabIds` and `resourceTypes`. Ported from BitChord's desktop app (web/desktop/src/dnr.ts).
 *
 * Responses need nothing: the server's answer comes from the page's own origin.
 */

type Rule = Browser.declarativeNetRequest.Rule;
type HeaderInfo = Browser.declarativeNetRequest.ModifyHeaderInfo;

interface Compiled {
  rule: Rule;
  url: RegExp | null;
}

const dynamicRules = new Map<number, Compiled>();
const sessionRules = new Map<number, Compiled>();

/** DNR's urlFilter syntax: `||` anchors a domain, `|` the start or end, `*` is anything, `^` a separator. */
export function compileUrlFilter(filter: string): RegExp {
  let source = '';
  let rest = filter;
  if (rest.startsWith('||')) {
    source = '^[a-z][a-z0-9+.-]*://(?:[^/?#]*\\.)?';
    rest = rest.slice(2);
  } else if (rest.startsWith('|')) {
    source = '^';
    rest = rest.slice(1);
  }
  const anchoredEnd = rest.endsWith('|');
  if (anchoredEnd) rest = rest.slice(0, -1);
  for (const char of rest) {
    if (char === '*') source += '.*';
    else if (char === '^') source += '(?:[^a-zA-Z0-9_.%-]|$)';
    else source += char.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  }
  if (anchoredEnd) source += '$';
  return new RegExp(source, 'i');
}

export function updateRules(scope: 'dynamic' | 'session', options: { removeRuleIds?: number[]; addRules?: Rule[] }): void {
  const rules = scope === 'dynamic' ? dynamicRules : sessionRules;
  for (const id of options.removeRuleIds ?? []) rules.delete(id);
  for (const rule of options.addRules ?? []) {
    rules.set(rule.id, { rule, url: rule.condition.urlFilter ? compileUrlFilter(rule.condition.urlFilter) : null });
  }
}

export interface RequestContext {
  url: string;
  /** DNR's name: xmlhttprequest for fetches. */
  resourceType: string;
  /** The extension's own request (the bridge's lib code), as `tabIds: [-1]` means. */
  own: boolean;
  /** The page's hostname, for `initiatorDomains`; null for the extension's own requests. */
  initiator: string | null;
}

function matches({ rule, url }: Compiled, request: RequestContext): boolean {
  const { condition } = rule;
  if (url && !url.test(request.url)) return false;
  if (condition.resourceTypes && !condition.resourceTypes.includes(request.resourceType as never)) return false;
  if (condition.tabIds && !(request.own && condition.tabIds.includes(-1))) return false;
  if (condition.initiatorDomains) {
    const host = request.initiator;
    if (request.own || !host) return false;
    if (!condition.initiatorDomains.some((domain) => host === domain || host.endsWith(`.${domain}`))) return false;
  }
  return true;
}

/** Applies every matching rule's request headers to `headers`, highest priority first; the first change to a header wins. */
export function applyRequestRules(request: RequestContext, headers: Headers): void {
  const found: Rule[] = [];
  for (const rules of [sessionRules, dynamicRules]) {
    for (const compiled of rules.values()) {
      if (compiled.rule.action.type === 'modifyHeaders' && matches(compiled, request)) found.push(compiled.rule);
    }
  }
  found.sort((a, b) => (b.priority ?? 1) - (a.priority ?? 1));
  const touched = new Set<string>();
  for (const rule of found) {
    for (const info of (rule.action.requestHeaders ?? []) as HeaderInfo[]) {
      const name = info.header.toLowerCase();
      if (touched.has(name)) continue;
      touched.add(name);
      if (info.operation === 'remove') headers.delete(info.header);
      else if (info.value !== undefined) headers.set(info.header, info.value);
    }
  }
}

/** Whether any rule applies: the requests the extension would have changed, which the server makes instead. */
export function hasMatchingRule(request: RequestContext): boolean {
  for (const rules of [sessionRules, dynamicRules]) {
    for (const compiled of rules.values()) {
      if (compiled.rule.action.type === 'modifyHeaders' && matches(compiled, request)) return true;
    }
  }
  return false;
}
