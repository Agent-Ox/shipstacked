// The one serializer for JSON-LD placed inside <script type="application/ld+json">.
// JSON.stringify does not escape "<", so a user-supplied string containing
// "</script>" would close the tag and inject HTML. Escaping <, > and & (and the
// U+2028/U+2029 line separators) as \u sequences keeps the JSON value identical
// for parsers and makes the markup inert.
const UNSAFE = new RegExp(
  '[<>&' + String.fromCharCode(0x2028) + String.fromCharCode(0x2029) + ']',
  'g',
)

export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data).replace(
    UNSAFE,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  )
}
