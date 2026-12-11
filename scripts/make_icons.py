"""生成扩展图标（16/32/48/128 PNG）。

标识：深蓝 #0B1F8C 底 + 白色像素路由符号。
按 16×16 网格整数倍绘制，低尺寸保持像素硬边。

依赖 Pillow。用法：
    python scripts/make_icons.py
"""

from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "extension" / "icons"
NAVY = (11, 31, 140, 255)
WHITE = (255, 255, 255, 255)

# 16×16 网格上的白色形状（扩展图标的像素规范）
RECTS = [
    (2, 10, 3, 3),
    (5, 11, 2, 2),
    (6, 5, 2, 8),
    (6, 5, 3, 2),
]
POLYGON = [(9, 3), (9, 9), (14, 6)]


def build(size: int) -> Image.Image:
    image = Image.new("RGBA", (size, size), NAVY)
    draw = ImageDraw.Draw(image)
    scale = size / 16
    for x, y, w, h in RECTS:
        draw.rectangle(
            [
                round(x * scale),
                round(y * scale),
                round((x + w) * scale) - 1,
                round((y + h) * scale) - 1,
            ],
            fill=WHITE,
        )
    draw.polygon([(round(x * scale), round(y * scale)) for x, y in POLYGON], fill=WHITE)
    return image


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for size in (16, 32, 48, 128):
        path = OUT / f"icon{size}.png"
        build(size).save(path, format="PNG", optimize=True)
        print(f"wrote {path} ({size}x{size})")


if __name__ == "__main__":
    main()
