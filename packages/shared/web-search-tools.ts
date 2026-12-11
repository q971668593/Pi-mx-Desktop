// web_search / web_fetch host tools (pi Desktop capability "web-search").
// Execution happens in Main (src/main/web-search/); the worker only forwards calls,
// mirroring the browser host-tool pattern.

export type JsonSchema = {
  type?: string
  properties?: Record<string, JsonSchema>
  required?: string[]
  items?: JsonSchema
  enum?: readonly string[]
  minimum?: number
  maximum?: number
  additionalProperties?: boolean
  description?: string
}

function obj(properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema {
  return { type: 'object', properties, required, additionalProperties: false }
}

function str(description: string): JsonSchema {
  return { type: 'string', description }
}

function num(description: string, minimum?: number, maximum?: number): JsonSchema {
  const schema: JsonSchema = { type: 'number', description }
  if (minimum !== undefined) schema.minimum = minimum
  if (maximum !== undefined) schema.maximum = maximum
  return schema
}

export type WebSearchToolDef = {
  name: string
  label: string
  description: string
  parameters: JsonSchema
}

/** Strip the `description` noise for the model-facing schema (kept for the settings UI). */
export function leanSchema(schema: JsonSchema): JsonSchema {
  const out: JsonSchema = { ...schema }
  delete out.description
  if (out.properties) {
    const props: Record<string, JsonSchema> = {}
    for (const [key, value] of Object.entries(out.properties)) {
      props[key] = leanSchema(value)
    }
    out.properties = props
  }
  if (out.items) {
    out.items = leanSchema(out.items)
  }
  return out
}

export const WEB_SEARCH_TOOL_DEFS: WebSearchToolDef[] = [
  {
    name: 'web_search',
    label: 'Web search',
    description:
      'Search the public web for a query. Returns title, URL, and snippet for each hit. ' +
      'Use this before web_fetch when you only know the topic, then web_fetch the most promising URLs.',
    parameters: obj(
      {
        query: str('Search query in natural language or keywords.'),
        count: num('How many results to return (1-10, default 5).', 1, 10),
      },
      ['query'],
    ),
  },
  {
    name: 'web_fetch',
    label: 'Fetch web page',
    description:
      'Fetch a web page and return its main content as Markdown. ' +
      'Use after web_search, or when the user gives a URL. ' +
      'Content is truncated to about 20000 characters; pass offset to continue reading.',
    parameters: obj(
      {
        url: str('Full URL (http or https) to fetch.'),
        maxCharacters: num('Maximum characters to return in this chunk (default 20000).', 500, 20000),
        offset: num('Character offset to continue reading from (default 0).', 0),
      },
      ['url'],
    ),
  },
]

export const WEB_SEARCH_TOOL_NAMES: readonly string[] = WEB_SEARCH_TOOL_DEFS.map((def) => def.name)
export const WEB_SEARCH_CORE_TOOLS: readonly string[] = WEB_SEARCH_TOOL_NAMES
export const WEB_SEARCH_NAMESPACE = 'web-search-host'
