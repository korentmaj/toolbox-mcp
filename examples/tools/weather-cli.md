---
name: weather-cli
summary: Current weather for a city as one line of text, using the wttr.in service.
kind: cli
keywords: [weather, forecast, temperature, rain, city, wttr, curl]
run: curl "https://wttr.in/{city}?format=3"
inputs:
  city:
    type: string
    required: true
    description: City name; use + for spaces, for example New+York
updated: 2026-12-17
---

Needs internet access. The answer looks like `Berlin: ⛅️ +4°C`. In Windows PowerShell 5.1 write `curl.exe`, because `curl` is an alias for `Invoke-WebRequest` there.

Other formats of the same service:

- `?format=j1` returns JSON with the current conditions and a three-day forecast.
- `?0` prints only the current weather, `?1` adds today's forecast.
- Add `&m` for metric units or `&u` for US units.
