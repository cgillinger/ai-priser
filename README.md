# ai-priser

En statisk sida som visar dagens API-priser för de största AI-modellerna, i kronor och vardagliga mått.

## Källor
- Modellista och jämförelsepris: OpenRouter
- Listpris: LiteLLM (`model_prices_and_context_window.json`)
- Kurs USD till SEK: Frankfurter

Saknas en modell hos LiteLLM används OpenRouters pris. Skiljer källorna mer än 2 % visas båda.
Prisklassen bestäms av det pris sidan visar, alltså LiteLLM när det finns.

## Så räknas måtten
Kostnad i kronor = (tokens in × inpris + tokens ut × utpris) / 1 000 000 × kursen.
"Antal per krona" är 1 delat med kostnaden. De allmänna måtten bygger på antagna textmängder,
app-måtten på uppmätta anrop. Token räknas olika mellan leverantörer, så jämförelsen är ungefärlig.

## Uppdatering
`python3 scripts/update.py` (bara standardbiblioteket) skriver `data/latest.json` och `data/history.json`.
GitHub Actions kör det en gång per dygn. Misslyckas en källa skrivs ingenting.

Lokalt: `python3 -m http.server` i den här katalogen.

Publicering: välj "GitHub Actions" som källa för Pages i repots inställningar. Arbetsflödet publicerar
sidan efter varje körning och efter varje push till `main`.

## Ändra i `config.json`
- `providers`: leverantörer (OpenRouter-prefix, visningsnamn, LiteLLM-prefix)
- `exclude`: delsträngar i modell-id som utesluter en modell
- `dated_suffix`, `same_price_variants`: vilka dubbletter som utesluts
- `classes`: prisklasser efter utpris i dollar per miljon tokens
- `always_include`: modell-id som alltid visas
- `family_max_age_days`: hur gammal den nyaste modellen i en familj får vara för att visas
- `mine`: mönster och etikett; nyaste matchande modell visas alltid
- `measure_groups`: måtten (tokens in och ut, enhet `kr` eller `per_krona`, ev. `image`, `min_context`)

Ändringar slår igenom vid nästa körning av skriptet.
