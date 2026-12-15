"""Prepare the one permanent cover material a WeChat news article can reference."""
import base64
import io
import re

from PIL import Image, ImageOps

MAX_COVER = 2 * 1024 * 1024
MAX_SOURCE_PIXELS = 12_000_000
LEAD_WIDTH, SIDE = 940, 400


def _decode(value, field):
    if not isinstance(value, str):
        raise ValueError(f"missing or invalid {field}")
    header, _, encoded = value.partition(",")
    match = re.fullmatch(r"data:(image/[\w.+-]+);base64", header)
    if not match or not encoded:
        raise ValueError(f"invalid {field}")
    try:
        data = base64.b64decode(encoded, validate=True)
    except ValueError as e:
        raise ValueError(f"invalid {field}") from e
    if len(data) > MAX_COVER:
        raise ValueError(f"{field} exceeds 2MB")
    return data, match[1]


def _paste_cover(sheet, value, role, left, width):
    field = f"covers.{role}"
    data, _ = _decode(value, field)
    try:
        with Image.open(io.BytesIO(data), formats=("PNG", "JPEG", "GIF")) as source:
            if source.width * source.height > MAX_SOURCE_PIXELS:
                raise ValueError("image exceeds 12 megapixels")
            # Preserve the whole image, including edges, even for near-standard ratios.
            upright = ImageOps.exif_transpose(source).convert("RGBA")
            tile = ImageOps.contain(upright, (width, SIDE), Image.Resampling.LANCZOS)
            sheet.paste(tile, (left + (width - tile.width) // 2, (SIDE - tile.height) // 2), tile)
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError) as e:
        raise ValueError(f"invalid {field}: {e}") from e


def _sheet_crops():
    split = f"{LEAD_WIDTH / (LEAD_WIDTH + SIDE):.9f}"
    return {"crop_percent_list": [
        {"ratio": "2.35_1", "x1": "0", "y1": "0", "x2": split, "y2": "1"},
        {"ratio": "1_1", "x1": split, "y1": "0", "x2": "1", "y2": "1"},
    ]}


def prepare_cover(body):
    """Return the original or assembled material and its optional WeChat crop regions."""
    fields = body.keys() & {"cover_base64", "cover_sheet_base64", "covers"}
    if len(fields) != 1:
        raise ValueError("provide exactly one of cover_base64, cover_sheet_base64 or covers")
    if "cover_base64" in fields:
        data, mime = _decode(body["cover_base64"], "cover_base64")
        return data, mime, None
    if "cover_sheet_base64" in fields:
        data, mime = _decode(body["cover_sheet_base64"], "cover_sheet_base64")
        try:
            with Image.open(io.BytesIO(data), formats=("PNG",)) as sheet:
                if mime != "image/png" or sheet.size != (LEAD_WIDTH + SIDE, SIDE) or sheet.is_animated:
                    raise ValueError("expected a static 1340×400 PNG")
                sheet.load()
        except (OSError, ValueError, SyntaxError, Image.DecompressionBombError) as e:
            raise ValueError(f"invalid cover_sheet_base64: {e}") from e
        return data, mime, _sheet_crops()
    pair = body["covers"]
    if not isinstance(pair, dict) or pair.keys() != {"lead", "secondary"}:
        raise ValueError("covers requires both lead and secondary")
    sheet = Image.new("RGB", (LEAD_WIDTH + SIDE, SIDE), "white")
    _paste_cover(sheet, pair["lead"], "lead", 0, LEAD_WIDTH)
    _paste_cover(sheet, pair["secondary"], "secondary", LEAD_WIDTH, SIDE)
    out = io.BytesIO()
    sheet.save(out, format="PNG")
    return out.getvalue(), "image/png", _sheet_crops()
