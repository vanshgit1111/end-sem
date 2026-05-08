# ISS + News Intelligence Dashboard

This project is a React + Vite dashboard that includes:

- Live ISS tracking (auto-refresh every 15 seconds)
- Interactive Leaflet map with trajectory (last 15 points)
- ISS speed trend chart (last 30 readings, Haversine formula)
- Nearest place lookup and people in space section
- News dashboard (general + technology, total up to 10 articles)
- Search, sort, refresh, localStorage caching (15 minutes)
- Restricted AI chatbot powered by Hugging Face Mistral model
- Light/Dark theme with persistence
- Toast notifications, loading states, error handling, and retry actions

## Environment Variables

Create `.env` file:

```bash
VITE_NEWS_API_KEY=your_newsapi_key_here
VITE_AI_TOKEN=your_huggingface_token_here
```

## Run Locally

```bash
npm install
npm run dev
```

## Build

```bash
npm run build
```

## Deploy (Vercel)

```bash
npm i -g vercel
vercel login
vercel
vercel --prod
```

Add env vars in Vercel project settings:

- `VITE_NEWS_API_KEY`
- `VITE_AI_TOKEN`
