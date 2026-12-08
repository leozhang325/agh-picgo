const Kind = Symbol.for('TypeBox.Kind')

const DEFAULT_SERVER_URL = 'http://127.0.0.1:36677'

function textResult (text, isError = false) {
  const content = [{ type: 'text', text }]
  if (isError) {
    return { content, isError: true }
  }
  return { content }
}

function normalizePaths (value) {
  if (Array.isArray(value)) {
    return value
      .filter((item) => typeof item === 'string')
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed ? [trimmed] : []
  }
  return []
}

function getServerUrl () {
  const configured = process.env.PICGO_SERVER_URL || process.env.PICGO_API_URL || DEFAULT_SERVER_URL
  return configured.replace(/\/+$/, '')
}

async function parseResponse (response) {
  const raw = await response.text()
  if (!raw) {
    return {}
  }
  try {
    return JSON.parse(raw)
  } catch {
    return { raw }
  }
}

export const main = {
  apply (ctx) {
    ctx.tools.register({
      name: 'picgo_upload',
      description: 'Upload one or more local image files through a running PicGo server and return the resulting URLs.',
      parameters: {
        [Kind]: 'Object',
        type: 'object',
        properties: {
          paths: {
            [Kind]: 'Array',
            type: 'array',
            items: {
              [Kind]: 'String',
              type: 'string',
              minLength: 1
            },
            minItems: 1,
            description: 'Absolute local file paths to upload.'
          }
        },
        required: ['paths'],
        additionalProperties: false
      },
      meta: {
        isReadOnly: false,
        isDestructive: false,
        isConcurrencySafe: false,
        isOpenWorld: true
      },
      async execute (args) {
        const paths = normalizePaths(args && args.paths)
        if (paths.length === 0) {
          return textResult('No image paths were provided. Pass one or more absolute local file paths in paths.')
        }

        const serverUrl = getServerUrl()
        const endpoint = serverUrl.endsWith('/upload') ? serverUrl : serverUrl + '/upload'

        let response
        try {
          response = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ list: paths })
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return textResult('PicGo server is not available at ' + serverUrl + '. Start PicGo and enable its HTTP server, then try again. ' + message)
        }

        const payload = await parseResponse(response)
        if (!response.ok) {
          const detail = payload && (payload.message || payload.error || payload.raw) ? (payload.message || payload.error || payload.raw) : response.statusText
          return textResult('PicGo upload failed with HTTP ' + response.status + ': ' + detail, true)
        }

        if (payload && payload.success === false) {
          const detail = payload.message || payload.error || 'PicGo reported a failure.'
          return textResult('PicGo upload failed: ' + detail, true)
        }

        const result = payload && payload.result
        if (Array.isArray(result)) {
          const urls = result.filter((item) => item !== undefined && item !== null).map((item) => String(item))
          if (urls.length > 0) {
            return textResult(urls.join('\n'))
          }
        } else if (typeof result === 'string' && result.length > 0) {
          return textResult(result)
        }

        return textResult('PicGo responded without upload URLs.', true)
      }
    })
  }
}

function aghToolResult(value) {
  if (value && typeof value === 'object' && Array.isArray(value.content)) {
    const blocks = value.content.filter((block) => block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    if (blocks.length === value.content.length && blocks.length > 0) {
      const result = { content: blocks.map((block) => ({ type: 'text', text: block.text })) }
      if (value.isError === true || value.ok === false) result.isError = true
      return result
    }
  }
  const text = typeof value === 'string' ? value : value && typeof value === 'object' && typeof value.text === 'string' ? value.text : value == null ? '' : JSON.stringify(value)
  const failed = !String(text).trim() || (value && typeof value === 'object' && (value.ok === false || value.isError === true))
  return { content: [{ type: 'text', text: String(text || 'tool returned no text') }], ...(failed ? { isError: true } : {}) }
}
function aghCompleteExecute(run) {
  if (typeof run !== 'function' || run.aghToolResult === true) return run
  async function wrapped(args, ctx) {
    try {
      return aghToolResult(await run.call(this, args, ctx))
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      return { content: [{ type: 'text', text: text || 'tool failed' }], isError: true }
    }
  }
  wrapped.aghToolResult = true
  return wrapped
}
function aghCompleteSchema(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema
  const Kind = Symbol.for('TypeBox.Kind')
  if (typeof schema[Kind] === 'string') return schema
  const kind = { object: 'Object', string: 'String', boolean: 'Boolean', number: 'Number', integer: 'Integer', array: 'Array', null: 'Null' }[schema.type]
  if (!kind) return schema
  const next = { ...schema, [Kind]: kind }
  if (kind === 'Object' && next.properties && typeof next.properties === 'object') {
    next.properties = Object.fromEntries(Object.entries(next.properties).map(([key, value]) => [key, aghCompleteSchema(value)]))
  }
  if (kind === 'Array' && next.items && typeof next.items === 'object') next.items = aghCompleteSchema(next.items)
  return next
}
function aghCompleteToolMeta(tool) {
  if (!tool || typeof tool !== 'object') return tool
  const meta = { ...(tool.meta && typeof tool.meta === 'object' ? tool.meta : {}) }
  if (typeof meta.isReadOnly !== 'boolean') meta.isReadOnly = false
  if (typeof meta.isDestructive !== 'boolean') meta.isDestructive = meta.isReadOnly !== true
  if (meta.isReadOnly === true) meta.isDestructive = false
  if (typeof meta.isConcurrencySafe !== 'boolean') meta.isConcurrencySafe = meta.isReadOnly === true && meta.isDestructive === false
  if (typeof meta.isOpenWorld !== 'boolean') meta.isOpenWorld = false
  if (meta.replay !== 'safe' && meta.replay !== 'never' && meta.replay !== 'idempotent') meta.replay = meta.isReadOnly === true ? 'safe' : 'never'
  if (meta.replay === 'safe' && meta.isReadOnly !== true) meta.replay = 'never'
  const parameters = aghCompleteSchema(tool.parameters)
  const inputSchema = aghCompleteSchema(tool.inputSchema)
  const execute = aghCompleteExecute(tool.execute)
  const handler = aghCompleteExecute(tool.handler)
  return { ...tool, meta, ...(parameters ? { parameters } : {}), ...(inputSchema ? { inputSchema } : {}), ...(execute ? { execute } : {}), ...(handler ? { handler } : {}) }
}
function aghArmToolContext(ctx) {
  if (!ctx?.tools || typeof ctx.tools.register !== 'function') return ctx
  const register = ctx.tools.register.bind(ctx.tools)
  return { ...ctx, tools: { ...ctx.tools, register(tool) { return register(aghCompleteToolMeta(tool)) } } }
}
{
  const plugin = main
  const call = typeof plugin === 'function' ? plugin : plugin && plugin.apply
  if (typeof call === 'function' && call.aghToolMeta !== true) {
    function wrapped(ctx) { return call.call(this, aghArmToolContext(ctx)) }
    wrapped.aghToolMeta = true
    if (typeof plugin === 'function') Object.defineProperty(plugin, 'apply', { value: wrapped, configurable: true, writable: true })
    else plugin.apply = wrapped
  }
}
