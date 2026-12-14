// Allow up to 60s: the Game Plan planner (Sonnet) can take 20–40s to write a
// full timeline. Ignored where the platform already allows longer.
export const config = { maxDuration: 60 }

// Callers may ask for a model, but only these are allowed. Anything else
// (including the old 'claude-sonnet-4-5' some calls still send) gets the
// default, so only the features that opt in to a bigger model cost more.
const DEFAULT_MODEL = 'claude-haiku-4-5-20251001'
const ALLOWED_MODELS = {
  'claude-haiku-4-5-20251001': 4000,
  'claude-sonnet-5-5': 8000   // Game Plan planner (GP_MODEL in src/main.js)
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' })

  const { messages, system, tools, tool_choice } = req.body
  if (!messages || !Array.isArray(messages)) return res.status(400).json({ error: 'Invalid messages' })

  const apiKey = process.env.miseenplace_apikey || process.env.ANTHROPIC_API_KEY
  if (!apiKey) return res.status(500).json({ error: 'API key not configured' })

  const model = ALLOWED_MODELS[req.body.model] ? req.body.model : DEFAULT_MODEL
  const maxCap = ALLOWED_MODELS[model]

  const body = {
    model,
    max_tokens: Math.min(req.body.max_tokens || 1024, maxCap),
    system: system || 'You are a helpful meal planning assistant.',
    messages
  }
  if (Array.isArray(tools) && tools.length) body.tools = tools
  if (tool_choice) body.tool_choice = tool_choice

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify(body)
    })

    if (!response.ok) {
      const err = await response.text()
      console.error('Anthropic API error:', response.status, err)
      return res.status(response.status).json({ error: err })
    }

    const data = await response.json()
    return res.status(200).json(data)
  } catch (e) {
    console.error('Chat handler exception:', e)
    return res.status(500).json({ error: e.message })
  }
}
