# GharMitra — Colorful Agentic AI Home Help Concierge

An original, colorful, zero-dependency Node.js web app powered by **NVIDIA NIM** that acts as a warm human concierge agent to find, compare, and book trusted home helpers:
- Home Maids (daily, part-time, full-time)
- Cooks (North/South Indian, healthy/diet meals)
- Plumbers & Electricians
- Home Appliance Technicians (AC, washing machine, fridge, microwave, RO purifier)
- Carpenters & Deep Cleaning Teams

## Run Locally

```bash
cd gharmitra-ai
node server.js
```

Then open `http://localhost:3090`.

## Configuration

Update `.env` (or copy `.env.example` to `.env`):

```env
NVIDIA_API_KEY=your_nvidia_nim_api_key_here
NVIDIA_BASE_URL=https://integrate.api.nvidia.com/v1
NVIDIA_MODEL=meta/llama-3.1-70b-instruct
PORT=3090
```

> Never commit your `.env` file with a real API key to a public repository.
