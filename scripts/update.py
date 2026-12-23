#!/usr/bin/env python3
"""Hämtar modellpriser och växelkurs och skriver data/latest.json och data/history.json."""
import datetime
import json
import math
import os
import re
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OPENROUTER = "https://openrouter.ai/api/v1/models"
LITELLM = "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json"
FX = "https://api.frankfurter.dev/v1/latest?base=USD&symbols=SEK"


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "ai-priser/1.0", "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as response:
        return json.load(response)


def per_million(value):
    """Pris per token -> USD per miljon tokens. None om priset saknas eller är ogiltigt."""
    try:
        price = round(float(value) * 1e6, 6)
    except (TypeError, ValueError):
        return None
    return price if math.isfinite(price) and price >= 0 else None


def litellm_price(name, prefix, table):
    variants = [name, name.replace(".", "-"), re.sub(r"(?<=\d)-(?=\d)", ".", name)]
    for variant in variants:
        for key in (f"{prefix}/{variant}", variant):
            entry = table.get(key)
            if not isinstance(entry, dict):
                continue
            price_in = per_million(entry.get("input_cost_per_token"))
            price_out = per_million(entry.get("output_cost_per_token"))
            if price_in and price_out:  # nollpriser räknas som att modellen saknas
                return (price_in, price_out), tiers(entry)
    return None, []


def tiers(entry):
    """Högre pris när en enskild fråga är större än ett visst antal tokens."""
    found = []
    for key, value in entry.items():
        match = re.fullmatch(r"input_cost_per_token_above_(\d+)k_tokens", key)
        if not match:
            continue
        price_in = per_million(value)
        price_out = per_million(entry.get(f"output_cost_per_token_above_{match.group(1)}k_tokens"))
        if price_in and price_out:
            found.append({"above": int(match.group(1)) * 1000, "price": [price_in, price_out]})
    return sorted(found, key=lambda t: t["above"])


def candidates(openrouter, litellm, config):
    providers = {p["id"]: p for p in config["providers"]}
    usable = {}
    for model in openrouter:
        model_id = model["id"]
        provider, _, name = model_id.partition("/")
        if provider not in providers or ":" in model_id or model_id.startswith("~"):
            continue
        if model.get("architecture", {}).get("output_modalities") != ["text"]:
            continue
        price_in = per_million(model.get("pricing", {}).get("prompt"))
        price_out = per_million(model.get("pricing", {}).get("completion"))
        if not price_in or not price_out:
            continue
        usable[model_id] = (model, provider, name, (price_in, price_out))

    date_suffix = re.compile(config["dated_suffix"])
    result = []
    for model_id, (model, provider, name, or_price) in usable.items():
        if any(pattern in model_id for pattern in config["exclude"]):
            continue
        undated = date_suffix.sub("", model_id)
        if undated != model_id and undated in usable:
            continue
        if any(model_id.endswith(s) and (base := usable.get(model_id[:-len(s)])) and base[3] == or_price
               for s in config["same_price_variants"]):
            continue
        list_price, price_tiers = litellm_price(name, providers[provider]["litellm"], litellm)
        price = list_price or or_price
        differs = bool(list_price) and any(
            abs(a - b) / b > config["diff_threshold"] for a, b in zip(or_price, list_price))
        display = model.get("name") or name
        result.append({
            "id": model_id,
            "provider": provider,
            "provider_name": providers[provider]["name"],
            "pricing_url": providers[provider].get("pricing_url", ""),
            "name": display.split(": ", 1)[-1],
            "class": next(c["id"] for c in config["classes"] if price[1] >= c["min_output_usd"]),
            "price": list(price),
            "source": "litellm" if list_price else "openrouter",
            "openrouter": list(or_price),
            "litellm": list(list_price) if list_price else None,
            "differs": differs,
            "tiers": price_tiers,
            "context_length": model.get("context_length") or 0,
            "image": "image" in model.get("architecture", {}).get("input_modalities", []),
            "created": model.get("created") or 0,
            "hf_id": model.get("hugging_face_id") or "",
            "mine": None,
        })
    return result


def family(model, config):
    """Modellfamilj: id utan versionsnummer och utan variantsuffix, t.ex. claude-opus eller gpt-sol."""
    name = model["id"].split("/", 1)[1]
    for suffix in config["same_price_variants"]:
        if name.endswith(suffix):
            name = name[:-len(suffix)]
    name = re.sub(r"-+", "-", re.sub(r"\d+(\.\d+)*", "", name)).strip("-")
    return model["provider"], name


def select(models, config):
    newest_first = sorted(models, key=lambda m: (m["created"], m["id"]), reverse=True)
    chosen = {}
    # Golv: den nyaste modellen i varje prisklass per leverantör, oavsett ålder.
    seen_classes = set()
    for model in newest_first:
        key = (model["provider"], model["class"])
        if key not in seen_classes:
            seen_classes.add(key)
            chosen[model["id"]] = model
    # Den nyaste modellen i varje familj, om den är tillräckligt ny. Gör att toppmodeller
    # som delar prisklass (t.ex. två modeller över 15 dollar) båda kommer med.
    cutoff = (newest_first[0]["created"] if newest_first else 0) - config["family_max_age_days"] * 86400
    seen_families = set()
    for model in newest_first:
        key = family(model, config)
        if key not in seen_families:
            seen_families.add(key)
            if model["created"] >= cutoff:
                chosen[model["id"]] = model
    for rule in config["mine"]:
        match = next((m for m in newest_first if rule["pattern"] in m["id"]), None)
        if match:
            match["mine"] = {"label": rule["label"], "url": rule.get("url", "")}
            chosen[match["id"]] = match
    for model in newest_first:
        if model["id"] in config["always_include"]:
            chosen[model["id"]] = model
    order = [p["id"] for p in config["providers"]]
    return sorted(chosen.values(), key=lambda m: (order.index(m["provider"]), -m["price"][1], m["id"]))


def parameters(model):
    """Modellens storlek i miljarder parametrar (totalt, aktiva). None om den inte går att få fram.

    Namnet går först (t.ex. 35B-A3B = 35 miljarder varav 3 aktiva åt gången); annars Hugging Faces uppgift.
    """
    name = model["hf_id"].split("/")[-1]
    active = re.search(r"(?<![0-9A-Za-z.])A(\d+(?:\.\d+)?)B(?![A-Za-z])", name)
    total = re.search(r"(?<![0-9A-Za-z.])(\d+(?:\.\d+)?)([BT])(?![A-Za-z])", name)
    if total:
        billions = float(total.group(1)) * (1000 if total.group(2) == "T" else 1)
    else:
        try:
            billions = fetch(f"https://huggingface.co/api/models/{model['hf_id']}")["safetensors"]["total"] / 1e9
        except Exception:  # storleken är en bonusuppgift; saknas den visas ingen markering
            return None, None
    return billions, float(active.group(1)) if active else None


def local_fit(model, rules):
    """Bedömer om modellen går att köra hemma, per datorfall: "bra", "langsamt" eller None."""
    if not model["hf_id"]:
        return None
    billions, active = parameters(model)
    if not billions:
        return None
    size = billions * rules["gb_per_billion"]  # ungefärlig storlek nedkomprimerad till 4 bitar
    verdicts = {}
    for case in rules["cases"]:
        gpu = max(case["vram_gb"] - rules["vram_reserve_gb"], 0)
        if size > gpu + case["ram_gb"] * rules["ram_usable_fraction"]:
            verdicts[case["id"]] = None
        elif gpu / size >= rules["fast_gpu_fraction"] or (active and active <= rules["fast_active_billion"]):
            verdicts[case["id"]] = "bra"
        else:
            verdicts[case["id"]] = "langsamt"
    if not any(verdicts.values()):
        return None
    return {"billions": round(billions, 1), "active": active, "size_gb": round(size), "cases": verdicts}


def write_json(path, data, **options):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, **options) + "\n", encoding="utf-8")
    os.replace(temporary, path)


def main():
    config = json.loads((ROOT / "config.json").read_text(encoding="utf-8"))

    # Allt hämtas och kontrolleras innan något skrivs: ett fel lämnar gårdagens data orörda.
    openrouter = fetch(OPENROUTER)["data"]
    litellm = fetch(LITELLM)
    fx = fetch(FX)
    rate = fx["rates"]["SEK"]
    if not isinstance(rate, (int, float)) or not rate > 0:
        sys.exit(f"Ogiltig växelkurs: {rate!r}")

    models = select(candidates(openrouter, litellm, config), config)
    for model in models:
        model["local"] = local_fit(model, config["local"])
    missing = {p["id"] for p in config["providers"]} - {m["provider"] for m in models}
    if missing:
        sys.exit(f"Inga modeller för: {', '.join(sorted(missing))}. Inget skrivet.")

    now = datetime.datetime.now(datetime.timezone.utc)
    today = now.date().isoformat()
    data_dir = ROOT / "data"
    data_dir.mkdir(exist_ok=True)
    history_path = data_dir / "history.json"
    history = json.loads(history_path.read_text(encoding="utf-8")) if history_path.exists() else {}
    history[today] = {"sek": rate, "models": {m["id"]: m["price"] for m in models}}

    latest = {
        "generated_at": now.isoformat(timespec="seconds"),
        "date": today,
        "fx": {"usd_sek": rate, "date": fx.get("date")},
        "providers": [{"name": p["name"], "pricing_url": p.get("pricing_url", "")} for p in config["providers"]],
        "local_cases": config["local"]["cases"],
        "classes": config["classes"],
        "measure_groups": config["measure_groups"],
        "default_sort": config["default_sort"],
        "models": models,
    }
    write_json(history_path, dict(sorted(history.items())), separators=(",", ":"))
    write_json(data_dir / "latest.json", latest, indent=1)
    print(f"{len(models)} modeller, kurs {rate}, {sum(m['differs'] for m in models)} där källorna skiljer sig")


if __name__ == "__main__":
    main()
