import { useEffect, useMemo, useState } from 'react'
import { Line, Doughnut } from 'react-chartjs-2'
import {
  CategoryScale,
  Chart as ChartJS,
  Legend,
  LineElement,
  LinearScale,
  PointElement,
  ArcElement,
  TimeScale,
  Tooltip,
} from 'chart.js'
import { MapContainer, Marker, Polyline, TileLayer, Tooltip as MapTooltip } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, ArcElement, TimeScale, Tooltip, Legend)

const CACHE_TTL_MS = 15 * 60 * 1000
const NEWS_CATEGORIES = ['general', 'technology']
const ISS_NOW_URLS = [
  'https://api.wheretheiss.at/v1/satellites/25544', // HTTPS, CORS-enabled
  '/api/iss',                                        // Vite proxy → open-notify (no CORS issue)
]
const ASTRONAUTS_URLS = [
  'https://lldev.thespacedevs.com/2.2.0/astronaut/?in_space=true&limit=20',
  '/api/astros',  // Vite proxy → open-notify
]

const HF_MODEL_URL = 'https://api-inference.huggingface.co/models/mistralai/Mistral-7B-Instruct-v0.2'
const LIVE_NEWS_URLS = {
  general: ['https://api.spaceflightnewsapi.net/v4/articles/?limit=5&offset=0'],
  technology: ['https://api.spaceflightnewsapi.net/v4/blogs/?limit=5&offset=0'],
}
// No static/demo seed data. All sections are live-fetch only.

const customIcon = L.icon({
  iconUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png',
  shadowUrl: 'https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png',
  iconSize: [25, 41],
  iconAnchor: [12, 41],
  popupAnchor: [1, -34],
  shadowSize: [41, 41],
})

const toRad = (deg) => deg * (Math.PI / 180)

function calculateSpeed(pos1, pos2, timeDiffSeconds) {
  if (!pos1 || !pos2 || timeDiffSeconds <= 0) return 0
  const R = 6371
  const dLat = toRad(pos2.lat - pos1.lat)
  const dLon = toRad(pos2.lng - pos1.lng)
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(pos1.lat)) * Math.cos(toRad(pos2.lat)) * Math.sin(dLon / 2) * Math.sin(dLon / 2)
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
  const distance = R * c
  return (distance / timeDiffSeconds) * 3600
}

const fmtDate = (val) => {
  if (!val) return 'Unknown date'
  return new Date(val).toLocaleString()
}

const pushToast = (setToasts, message, type = 'info') => {
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  setToasts((prev) => [...prev, { id, message, type }])
  setTimeout(() => {
    setToasts((prev) => prev.filter((t) => t.id !== id))
  }, 2800)
}

const isDashboardQuestion = (text) => /(iss|station|space|astronaut|news|article|speed|location|dashboard|map|source)/i.test(text)

const buildFallbackUrls = (url) => [
  url
]

const fetchWithTimeout = async (url, timeoutMs = 8000, options = {}) => {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...options, signal: controller.signal })
  } finally {
    clearTimeout(timeout)
  }
}

const fetchJsonWithFallback = async (urls) => {
  let lastError = null
  for (const originalUrl of urls) {
    const candidates = buildFallbackUrls(originalUrl)
    for (const url of candidates) {
      try {
        const res = await fetchWithTimeout(url)
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return await res.json()
      } catch (error) {
        lastError = error
      }
    }
  }
  throw lastError || new Error('All endpoints failed')
}

const generateLocalAnswer = (question, dashboard) => {
  const q = question.toLowerCase()
  const {
    latestPosition,
    currentSpeed,
    nearestPlace,
    positionsCount,
    astronauts,
    allNews,
  } = dashboard

  if (q.includes('speed')) return `Current ISS speed is ${currentSpeed.toFixed(2)} km/h.`
  if (q.includes('location') || q.includes('where')) {
    if (!latestPosition) return 'I do not have that information in this dashboard data.'
    return `ISS is at latitude ${latestPosition.lat.toFixed(3)} and longitude ${latestPosition.lng.toFixed(3)} near ${nearestPlace}.`
  }
  if (q.includes('astronaut') || q.includes('people in space')) {
    return `People in space: ${astronauts.count}. Names: ${astronauts.list.join(', ') || 'N/A'}.`
  }
  if (q.includes('how many news') || q.includes('number of news') || q.includes('article count')) {
    return `There are ${allNews.length} news articles currently in the dashboard.`
  }
  if (q.includes('latest news') || q.includes('summar')) {
    const top = allNews.slice(0, 3)
    if (!top.length) return 'I do not have that information in this dashboard data.'
    return `Top headlines: ${top.map((n, i) => `${i + 1}) ${n.title} (${n.source})`).join(' | ')}`
  }
  if (q.includes('tracked') || q.includes('positions')) {
    return `Tracked ISS positions in dashboard: ${positionsCount}.`
  }
  return 'I can answer ISS location, speed, astronauts, and dashboard news summaries.'
}

function App() {
  const [theme, setTheme] = useState(() => localStorage.getItem('theme') || 'light')
  const [positions, setPositions] = useState([])
  const [speedHistory, setSpeedHistory] = useState([])
  const [nearestPlace, setNearestPlace] = useState('Searching...')
  const [issLoading, setIssLoading] = useState(false)
  const [issError, setIssError] = useState('')
  const [issLastUpdated, setIssLastUpdated] = useState(null)
  const [astronauts, setAstronauts] = useState({ count: 0, list: [] })

  const [newsByCategory, setNewsByCategory] = useState({ general: [], technology: [] })
  const [newsLoading, setNewsLoading] = useState(false)
  const [newsError, setNewsError] = useState('')
  const [query, setQuery] = useState('')
  const [sortBy, setSortBy] = useState('date')
  const [activeCategory, setActiveCategory] = useState('all')

  const [chatOpen, setChatOpen] = useState(false)
  const [chatTyping, setChatTyping] = useState(false)
  const [chatInput, setChatInput] = useState('')
  const [chatMessages, setChatMessages] = useState(() => {
    const saved = localStorage.getItem('chat_messages')
    return saved ? JSON.parse(saved) : [{ role: 'assistant', content: 'Ask me about ISS and dashboard news only.' }]
  })
  const [toasts, setToasts] = useState([])
  // removed demo mode

  const latestPosition = positions[positions.length - 1]
  const currentSpeed = speedHistory[speedHistory.length - 1]?.speed ?? 0

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
    localStorage.setItem('theme', theme)
  }, [theme])

  useEffect(() => {
    localStorage.setItem('chat_messages', JSON.stringify(chatMessages.slice(-30)))
  }, [chatMessages])

  const getRegionFromCoords = (lat, lng) => {
    // Simple coordinate-based region name — no API, no CORS, no rate limits
    if (lat > 66.5) return 'Arctic Region'
    if (lat < -66.5) return 'Antarctic Region'
    if (lng >= -30 && lng <= 60 && lat >= -35 && lat <= 37) return 'Africa'
    if (lng >= 60 && lng <= 150 && lat >= -10 && lat <= 55) return 'Asia'
    if (lng >= -25 && lng <= 45 && lat >= 35 && lat <= 72) return 'Europe'
    if (lng >= -170 && lng <= -50 && lat >= 15 && lat <= 75) return 'North America'
    if (lng >= -85 && lng <= -35 && lat >= -60 && lat <= 15) return 'South America'
    if (lng >= 110 && lng <= 180 && lat >= -50 && lat <= -10) return 'Australia / Oceania'
    return 'Over ocean / remote area'
  }

  const fetchNearestPlace = (lat, lng) => {
    setNearestPlace(getRegionFromCoords(lat, lng))
  }

  const fetchISS = async (silent = false) => {
    if (!silent) setIssLoading(true)
    setIssError('')
    try {
      const data = await fetchJsonWithFallback(ISS_NOW_URLS)
      const lat = Number(data?.iss_position?.latitude ?? data?.latitude)
      const lng = Number(data?.iss_position?.longitude ?? data?.longitude)
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        throw new Error('Invalid ISS coordinates')
      }
      const timestamp = Date.now()
      setPositions((prev) => {
        const next = [...prev, { lat, lng, timestamp }].slice(-50)
        if (next.length > 1) {
          const p1 = next[next.length - 2]
          const p2 = next[next.length - 1]
          const deltaSec = (p2.timestamp - p1.timestamp) / 1000
          const speed = calculateSpeed(p1, p2, deltaSec)
          setSpeedHistory((old) => [...old, { speed, timestamp }].slice(-30))
        }
        return next
      })
      fetchNearestPlace(lat, lng)
      setIssLastUpdated(timestamp)
    } catch {
      setIssError('Unable to fetch ISS data. Try again.')
    } finally {
      setIssLoading(false)
    }
  }

  const fetchAstronauts = async () => {
    try {
      const data = await fetchJsonWithFallback(ASTRONAUTS_URLS)
      // Space Devs API returns { count, results: [{name, ...}] }
      // open-notify returns { number, people: [{name, ...}] }
      const list =
        data?.results?.map((p) => p.name) ||
        data?.people?.map((p) => p.name) ||
        []
      const count = data?.count ?? data?.number ?? list.length
      setAstronauts({ count, list })
    } catch {
      setAstronauts({ count: 0, list: [] })
    }
  }

  const getNewsCacheKey = (category) => `news_cache_${category}`

  const fetchCategoryNews = async (category, force = false) => {
    const cached = localStorage.getItem(getNewsCacheKey(category))
    if (!force && cached) {
      const parsed = JSON.parse(cached)
      if (Date.now() - parsed.fetchedAt < CACHE_TTL_MS) {
        setNewsByCategory((prev) => ({ ...prev, [category]: parsed.items }))
        return
      }
    }
    let items = []
    try {
      const sfData = await fetchJsonWithFallback(LIVE_NEWS_URLS[category] || [])
      items = (sfData?.results || []).slice(0, 5).map((item, idx) => ({
        id: `${category}-sf-${idx}-${item.published_at || Date.now()}`,
        category,
        title: item.title,
        source: item.news_site || 'Spaceflight News',
        author: item.authors?.map((a) => a.name).join(', ') || 'Unknown author',
        date: item.published_at,
        image: item.image_url,
        description: item.summary || 'No description available.',
        url: item.url,
      }))
    } catch {
      const apiKey = import.meta.env.VITE_NEWS_API_KEY
      if (!apiKey) throw new Error('Live news unavailable and VITE_NEWS_API_KEY missing')
      const backupUrl = `https://newsapi.org/v2/top-headlines?language=en&pageSize=5&category=${category}&apiKey=${apiKey}`
      const data = await fetchJsonWithFallback([backupUrl])
      if (data.status !== 'ok') throw new Error(data.message || 'News API failed')
      items = (data.articles || []).map((item, idx) => ({
        id: `${category}-${idx}-${item.publishedAt || Date.now()}`,
        category,
        title: item.title,
        source: item.source?.name || 'Unknown source',
        author: item.author || 'Unknown author',
        date: item.publishedAt,
        image: item.urlToImage,
        description: item.description || 'No description available.',
        url: item.url,
      }))
    }
    setNewsByCategory((prev) => ({ ...prev, [category]: items }))
    localStorage.setItem(getNewsCacheKey(category), JSON.stringify({ fetchedAt: Date.now(), items }))
  }

  const fetchAllNews = async (force = false) => {
    setNewsLoading(true)
    setNewsError('')
    try {
      const results = await Promise.allSettled(NEWS_CATEGORIES.map((category) => fetchCategoryNews(category, force)))
      if (results.every((r) => r.status === 'rejected')) throw new Error('All news sources failed')
    } catch {
      setNewsError('Unable to fetch news. Try refresh.')
    } finally {
      setNewsLoading(false)
    }
  }

  useEffect(() => {
    // Clear stale news cache so fresh data is always fetched on load
    NEWS_CATEGORIES.forEach((cat) => localStorage.removeItem(`news_cache_${cat}`))

    // Fetch ISS 3 times rapidly to build speed history so graph shows immediately
    fetchISS()
    fetchAstronauts()
    fetchAllNews(true)
    const buildGraph = async () => {
      await new Promise((r) => setTimeout(r, 3000))
      fetchISS(true)
      await new Promise((r) => setTimeout(r, 3000))
      fetchISS(true)
    }
    buildGraph()

    const issId = setInterval(() => fetchISS(true), 15000)
    const newsId = setInterval(() => fetchAllNews(true), 60000)
    return () => {
      clearInterval(issId)
      clearInterval(newsId)
    }
  }, [])

  const allNews = useMemo(() => {
    let list = [...newsByCategory.general, ...newsByCategory.technology]
    if (activeCategory !== 'all') list = list.filter((n) => n.category === activeCategory)
    if (query.trim()) {
      const q = query.toLowerCase()
      list = list.filter((n) => [n.title, n.source, n.author, n.description].join(' ').toLowerCase().includes(q))
    }
    list.sort((a, b) =>
      sortBy === 'source'
        ? a.source.localeCompare(b.source)
        : new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime(),
    )
    return list
  }, [newsByCategory, activeCategory, query, sortBy])

  const lineData = {
    labels: speedHistory.map((entry) => new Date(entry.timestamp).toLocaleTimeString()),
    datasets: [
      {
        label: 'ISS Speed (km/h)',
        data: speedHistory.map((entry) => Number(entry.speed.toFixed(2))),
        borderColor: '#df5252',
        backgroundColor: 'rgba(223,82,82,0.2)',
        borderWidth: 2,
        pointRadius: 0,
        tension: 0.3,
      },
    ],
  }

  const speedValues = speedHistory.map((entry) => entry.speed).filter((v) => Number.isFinite(v) && v > 0)
  const yMin = speedValues.length ? Math.floor((Math.min(...speedValues) - 50) / 10) * 10 : undefined
  const yMax = speedValues.length ? Math.ceil((Math.max(...speedValues) + 50) / 10) * 10 : undefined

  const lineOptions = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: { legend: { position: 'top' } },
    scales: {
      y: {
        min: yMin,
        max: yMax,
        ticks: { callback: (v) => Number(v).toLocaleString() },
      },
    },
  }

  const categoryCounts = {
    general: newsByCategory.general.length,
    technology: newsByCategory.technology.length,
  }

  const doughnutData = {
    labels: ['General', 'Technology'],
    datasets: [
      {
        data: [categoryCounts.general, categoryCounts.technology],
        backgroundColor: ['#3b82f6', '#22c55e'],
      },
    ],
  }

  const askBot = async () => {
    const trimmed = chatInput.trim()
    if (!trimmed) return
    const userMsg = { role: 'user', content: trimmed }
    setChatMessages((prev) => [...prev, userMsg].slice(-30))
    setChatInput('')
    if (!isDashboardQuestion(trimmed)) {
      setChatMessages((prev) => [
        ...prev,
        { role: 'assistant', content: 'I can only answer ISS and dashboard news questions.' },
      ].slice(-30))
      return
    }
    setChatTyping(true)
    const localAnswer = generateLocalAnswer(trimmed, {
      latestPosition,
      currentSpeed,
      nearestPlace,
      positionsCount: positions.length,
      astronauts,
      allNews,
    })
    try {
      const token = import.meta.env.VITE_AI_TOKEN
      if (!token) throw new Error('Missing AI token')
      const newsSnapshot = allNews
        .slice(0, 10)
        .map((n, i) => `${i + 1}. ${n.title} (${n.source}, ${fmtDate(n.date)})`)
        .join('\n')
      const context = `ISS latitude: ${latestPosition?.lat ?? 'N/A'}, longitude: ${latestPosition?.lng ?? 'N/A'}
ISS speed km/h: ${currentSpeed.toFixed(2)}
Nearest place: ${nearestPlace}
Tracked positions: ${positions.length}
Astronaut count: ${astronauts.count}
Astronaut names: ${astronauts.list.join(', ') || 'N/A'}
News count: ${allNews.length}
News headlines:\n${newsSnapshot}`

      const prompt = `[INST] You are a strict dashboard assistant.
Use ONLY this data block and never use outside knowledge.
If answer not in data, reply exactly: "I do not have that information in this dashboard data."
DATA:\n${context}\n\nQuestion: ${trimmed} [/INST]`

      const promptRes = await fetchWithTimeout(HF_MODEL_URL, 9000, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          inputs: prompt,
          parameters: { max_new_tokens: 180, temperature: 0.2, return_full_text: false },
          options: { wait_for_model: true },
        }),
      })
      if (!promptRes.ok) throw new Error(`HF generation failed ${promptRes.status}`)
      const hfData = await promptRes.json()
      const answer = Array.isArray(hfData) ? hfData[0]?.generated_text : hfData?.generated_text
      setChatMessages((prev) => [
        ...prev,
        { role: 'assistant', content: answer?.trim() || localAnswer },
      ].slice(-30))
    } catch {
      setChatMessages((prev) => [...prev, { role: 'assistant', content: localAnswer }].slice(-30))
    } finally {
      setChatTyping(false)
    }
  }

  return (
    <main className="app">
      <header className="header card">
        <div>
          <p className="eyebrow">Mission Control Dashboard</p>
          <h1>Real-Time ISS and News Intelligence</h1>
        </div>
        <button className="btn" onClick={() => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'))}>
          Switch to {theme === 'light' ? 'Dark' : 'Light'}
        </button>
      </header>
      <section className="grid">
        <article className="card iss-card">
          <div className="section-head">
            <h2>ISS Live Tracking</h2>
            <div className="actions">
              <button className="btn" onClick={() => fetchISS()}>Refresh Now</button>
              <span className="pill">Auto-refresh: ON</span>
            </div>
          </div>
          <div className="stats">
            <div><small>Latitude / Longitude</small><strong>{latestPosition ? `${latestPosition.lat.toFixed(3)}, ${latestPosition.lng.toFixed(3)}` : '--'}</strong></div>
            <div><small>Speed</small><strong>{currentSpeed.toFixed(2)} km/h</strong></div>
            <div><small>Nearest Place</small><strong>{nearestPlace}</strong></div>
            <div><small>Tracked Positions</small><strong>{positions.length}</strong></div>
          </div>
          <p className="muted" style={{ marginTop: '-0.2rem', marginBottom: '0.6rem' }}>
            Last updated: <strong>{issLastUpdated ? new Date(issLastUpdated).toLocaleTimeString() : '—'}</strong>
          </p>
          {issLoading && <p className="muted">Loading ISS data...</p>}
          {issError && <p className="error">{issError} <button className="link" onClick={() => fetchISS()}>Retry</button></p>}
          <div className="map-wrap">
            <MapContainer center={[0, 0]} zoom={2} scrollWheelZoom className="map">
              <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
              {positions.length > 1 && <Polyline positions={positions.slice(-15).map((p) => [p.lat, p.lng])} color="#e85c5c" />}
              {latestPosition && (
                <Marker position={[latestPosition.lat, latestPosition.lng]} icon={customIcon}>
                  <MapTooltip direction="top" offset={[0, -10]} opacity={1} permanent={false}>
                    ISS: {latestPosition.lat.toFixed(2)}, {latestPosition.lng.toFixed(2)}
                  </MapTooltip>
                </Marker>
              )}
            </MapContainer>
          </div>
          <div className="astronauts">
            <h3>People in Space Right Now: {astronauts.count}</h3>
            <p>{astronauts.list.join(', ') || 'No names available.'}</p>
          </div>
        </article>

        <article className="card speed-card">
          <h2>ISS Speed Trend</h2>
          <div className="speed-wrap">
            <Line data={lineData} options={lineOptions} />
          </div>
        </article>
      </section>

      <section className="grid news-grid">
        <article className="card">
          <div className="section-head">
            <h2>News Distribution</h2>
            <span className="muted">Click a slice to filter</span>
          </div>
          <div className="chart-small">
            <Doughnut
              data={doughnutData}
              options={{
                onClick: (_, els) => {
                  if (!els.length) return setActiveCategory('all')
                  setActiveCategory(els[0].index === 0 ? 'general' : 'technology')
                },
                plugins: { legend: { position: 'bottom' } },
              }}
            />
          </div>
          <button className="btn" onClick={() => setActiveCategory('all')}>Clear Filter</button>
        </article>

        <article className="card news-card">
          <div className="section-head">
            <h2>Breaking News</h2>
            <div className="actions">
              <button className="btn" onClick={() => fetchAllNews(true)}>Refresh All</button>
              <button className="btn" onClick={() => fetchCategoryNews('general', true)}>Refresh General</button>
              <button className="btn" onClick={() => fetchCategoryNews('technology', true)}>Refresh Tech</button>
            </div>
          </div>
          <div className="filters">
            <input
              placeholder="Search title, source, author..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <select value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
              <option value="date">Sort by Date</option>
              <option value="source">Sort by Source</option>
            </select>
          </div>
          {newsLoading && <p className="muted">Loading news...</p>}
          {newsError && <p className="error">{newsError} <button className="link" onClick={() => fetchAllNews(true)}>Retry</button></p>}
          <div className="news-list">
            {allNews.slice(0, 10).map((article) => (
              <article key={article.id} className="news-item">
                <img src={article.image || 'https://placehold.co/180x100?text=News'} alt={article.title} />
                <div>
                  <h4>{article.title}</h4>
                  <p className="meta">{article.source} • {article.author} • {fmtDate(article.date)}</p>
                  <p>{article.description}</p>
                  <a href={article.url} target="_blank" rel="noreferrer" className="btn inline-btn">Read More</a>
                </div>
              </article>
            ))}
            {!newsLoading && allNews.length === 0 && <p className="muted">No articles available.</p>}
          </div>
        </article>
      </section>

      <button className="chat-fab" onClick={() => setChatOpen((v) => !v)}>💬</button>
      {chatOpen && (
        <aside className="chat-panel card">
          <div className="section-head">
            <h3>Dashboard AI Chat</h3>
            <div className="actions">
              <button className="btn" onClick={() => setChatMessages([{ role: 'assistant', content: 'Chat cleared.' }])}>Clear</button>
              <button className="btn" onClick={() => setChatOpen(false)}>Close</button>
            </div>
          </div>
          <div className="chat-messages">
            {chatMessages.map((m, idx) => (
              <p key={`${m.role}-${idx}`} className={m.role === 'user' ? 'bubble user' : 'bubble bot'}>{m.content}</p>
            ))}
            {chatTyping && <p className="bubble bot">Typing...</p>}
          </div>
          <div className="chat-input">
            <input
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && askBot()}
              placeholder="Ask about ISS and dashboard news..."
            />
            <button className="btn" onClick={askBot}>Send</button>
          </div>
        </aside>
      )}

      <div className="toasts">
        {toasts.map((toast) => (
          <div key={toast.id} className={`toast ${toast.type}`}>{toast.message}</div>
        ))}
      </div>
    </main>
  )
}

export default App
