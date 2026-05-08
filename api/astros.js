// Vercel serverless function — proxies open-notify astronauts endpoint (no CORS in production)
export default async function handler(req, res) {
  try {
    const response = await fetch('http://api.open-notify.org/astros.json')
    if (!response.ok) throw new Error(`upstream ${response.status}`)
    const data = await response.json()
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Cache-Control', 'no-store')
    res.status(200).json(data)
  } catch (err) {
    res.status(502).json({ error: err.message })
  }
}
