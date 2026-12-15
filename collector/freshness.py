"""Validate the small provider index independently of full market downloads."""

MARKET_KEYS = {"alliance": "eu-2-111", "horde": "eu-2-114", "neutral": "eu-2-117"}


def provider_versions(index, now_ms):
    if not isinstance(index, dict) or not isinstance(index.get("houses"), list):
        return None
    versions = {}
    for name, key in MARKET_KEYS.items():
        houses = [house for house in index["houses"] if isinstance(house, dict) and house.get("key") == key]
        if len(houses) != 1:
            return None
        stamp = houses[0].get("snapshot")
        if type(stamp) is not int or not 0 < stamp <= now_ms + 300_000:
            return None
        versions[name] = stamp
    return versions


def source_advanced(status, versions):
    published = status.get("markets") if isinstance(status, dict) else None
    return bool(versions and (not isinstance(published, dict) or any(
        type(published.get(name)) is not int or stamp > published[name]
        for name, stamp in versions.items())))
