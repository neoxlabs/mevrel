//! 窗口截图 —— 自绘界面 (读不到 UIA 元素) 的兜底眼睛。
//!
//! 对应 mac 的 `screencapture -x -t jpg` + `sips -Z 1280`。Windows 这边是 GDI:
//! `PrintWindow` 拿窗口位图 (PW_RENDERFULLCONTENT, 能拿到被遮挡/后台窗口的内容),
//! 失败退回 `BitBlt` 从屏幕 DC 抓窗口矩形。
//!
//! ─── 两个必须做的处理 ──────────────────────────────────────────────────────
//!   · **缩放**: 4K 屏上原图是几 MB, 而那几个 MB 要重新喂给模型 —— mac 那边靠
//!     sips 缩到 1280, 这里自己做一个盒式降采样 (area average), 不引 image crate:
//!     它拖进来的传递依赖实测在网差的机器上会直接拉不下来。
//!   · **落盘位置由调用方给**: 上层传 path (它必须落在 ~/.neox/run/shots/ 才被
//!     neox-asset:// 放行, 写系统临时目录的话渲染层 403, 卡片上是个破图)。
//!
//! 坐标: PrintWindow 出来的是**窗口矩形**的像素, 跟 UIA 的 bounding rect 同一
//! 坐标系 (都是物理像素, 因为桥声明了 PerMonitorV2)。所以模型按截图估的比例
//! (dx/dy, 0~1) 换算回窗口坐标是准的。

use std::fs::File;
use std::io::BufWriter;
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
    ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, SRCCOPY,
};
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};

/// 最长边缩到多少 (跟 mac 的 `sips -Z 1280` 对齐)
const MAX_EDGE: u32 = 1280;
const JPEG_QUALITY: u8 = 72;

/// 局部裁切区域 (归一化 0..1)
#[derive(Clone, Copy)]
pub struct CropRegion {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Set-of-Marks 标注框 (归一化 0..1)
#[derive(Clone, Copy)]
pub struct SomBox {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// 截图增强选项 (Wave 9: 局部 1:1 放大 + 10x10 标尺网格 + 上次点击红圈 + SoM 框)
#[derive(Default)]
pub struct CaptureOptions {
    pub crop: Option<CropRegion>,
    pub grid: bool,
    pub last_click: Option<(f64, f64)>,
    pub som_boxes: Vec<SomBox>,
}

/// 把窗口 (或屏幕对应区域) 存成 JPEG (兼容旧签名)。
pub fn capture_window(hwnd: HWND, rect: RECT, path: &str) -> Result<(u32, u32, u64), String> {
    capture_window_with_opts(hwnd, rect, path, &CaptureOptions::default())
}

/// 增强版窗口截图：支持 1:1 局部放大、10×10 标尺网格、点击落点红圈十字与确定性 SoM 框。
pub fn capture_window_with_opts(
    hwnd: HWND,
    rect: RECT,
    path: &str,
    opts: &CaptureOptions,
) -> Result<(u32, u32, u64), String> {
    let w = (rect.right - rect.left).max(1) as u32;
    let h = (rect.bottom - rect.top).max(1) as u32;
    let (mut bgra, mut bw, mut bh) = grab_bgra(hwnd, rect, w as i32, h as i32)?;

    if let Some(c) = opts.crop {
        let (cropped, cw, ch) = crop_bgra(&bgra, bw, bh, c);
        bgra = cropped;
        bw = cw;
        bh = ch;
    }

    /* BGRA → RGB (省掉一行 alpha), 同时按需降采样 */
    let (mut rgb, ow, oh) = to_rgb_scaled(&bgra, bw, bh, MAX_EDGE);

    if opts.grid {
        draw_grid_rgb(&mut rgb, ow, oh);
    }
    if !opts.som_boxes.is_empty() {
        draw_som_boxes_rgb(&mut rgb, ow, oh, &opts.som_boxes);
    }
    if let Some((lx, ly)) = opts.last_click {
        draw_crosshair_rgb(&mut rgb, ow, oh, lx, ly);
    }

    let file = File::create(path).map_err(|e| format!("写不进 {path}: {e}"))?;
    let mut writer = BufWriter::new(file);
    let encoder = jpeg_encoder::Encoder::new(&mut writer, JPEG_QUALITY);
    encoder
        .encode(&rgb, ow as u16, oh as u16, jpeg_encoder::ColorType::Rgb)
        .map_err(|e| format!("编 JPEG 失败: {e}"))?;

    let bytes = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    Ok((ow, oh, bytes))
}

/// 计算窗口画面 64-bit dHash (16 位十六进制)，用于自绘界面视觉帧差验证。
pub fn visual_hash_window(hwnd: HWND, rect: RECT) -> Result<String, String> {
    let w = (rect.right - rect.left).max(1) as u32;
    let h = (rect.bottom - rect.top).max(1) as u32;
    let (bgra, bw, bh) = grab_bgra(hwnd, rect, w as i32, h as i32)?;
    let mut luma = [0u32; 9 * 8];
    for gy in 0..8u32 {
        let sy = ((gy * bh) / 8).min(bh - 1);
        for gx in 0..9u32 {
            let sx = ((gx * bw) / 9).min(bw - 1);
            let idx = ((sy * bw + sx) * 4) as usize;
            let b = bgra[idx] as u32;
            let g = bgra[idx + 1] as u32;
            let r = bgra[idx + 2] as u32;
            luma[(gy * 9 + gx) as usize] = (r * 299 + g * 587 + b * 114) / 1000;
        }
    }
    let mut bits: u64 = 0;
    for gy in 0..8usize {
        for gx in 0..8usize {
            let left = luma[gy * 9 + gx];
            let right = luma[gy * 9 + gx + 1];
            if left > right {
                bits |= 1u64 << (gy * 8 + gx);
            }
        }
    }
    Ok(format!("{bits:016x}"))
}

fn crop_bgra(src: &[u8], w: u32, h: u32, c: CropRegion) -> (Vec<u8>, u32, u32) {
    let x0 = ((c.x.clamp(0.0, 0.99) * w as f64).floor() as u32).min(w.saturating_sub(1));
    let y0 = ((c.y.clamp(0.0, 0.99) * h as f64).floor() as u32).min(h.saturating_sub(1));
    let cw = ((c.w.clamp(0.02, 1.0) * w as f64).round() as u32).max(1).min(w - x0);
    let ch = ((c.h.clamp(0.02, 1.0) * h as f64).round() as u32).max(1).min(h - y0);
    let mut out = vec![0u8; (cw * ch * 4) as usize];
    for y in 0..ch {
        let src_off = (((y0 + y) * w + x0) * 4) as usize;
        let dst_off = ((y * cw) * 4) as usize;
        let row_bytes = (cw * 4) as usize;
        out[dst_off..dst_off + row_bytes].copy_from_slice(&src[src_off..src_off + row_bytes]);
    }
    (out, cw, ch)
}

fn blend_px(rgb: &mut [u8], w: u32, h: u32, x: i32, y: i32, r: u8, g: u8, b: u8, alpha: f32) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
        return;
    }
    let o = ((y as u32 * w + x as u32) * 3) as usize;
    let inv = 1.0 - alpha;
    rgb[o] = (rgb[o] as f32 * inv + r as f32 * alpha) as u8;
    rgb[o + 1] = (rgb[o + 1] as f32 * inv + g as f32 * alpha) as u8;
    rgb[o + 2] = (rgb[o + 2] as f32 * inv + b as f32 * alpha) as u8;
}

fn draw_grid_rgb(rgb: &mut [u8], w: u32, h: u32) {
    for step in 1..10u32 {
        let x = ((w * step) / 10) as i32;
        for y in 0..h as i32 {
            blend_px(rgb, w, h, x, y, 14, 165, 233, 0.42);
        }
        let y = ((h * step) / 10) as i32;
        for x in 0..w as i32 {
            blend_px(rgb, w, h, x, y, 14, 165, 233, 0.42);
        }
    }
}

fn draw_som_boxes_rgb(rgb: &mut [u8], w: u32, h: u32, boxes: &[SomBox]) {
    let palette: [(u8, u8, u8); 4] = [(239, 68, 68), (37, 99, 235), (16, 185, 129), (217, 119, 6)];
    for (idx, b) in boxes.iter().take(80).enumerate() {
        let (cr, cg, cb) = palette[idx % palette.len()];
        let x0 = (b.x.clamp(0.0, 1.0) * w as f64) as i32;
        let y0 = (b.y.clamp(0.0, 1.0) * h as f64) as i32;
        let x1 = ((b.x + b.w).clamp(0.0, 1.0) * w as f64) as i32;
        let y1 = ((b.y + b.h).clamp(0.0, 1.0) * h as f64) as i32;
        for x in x0..=x1 {
            blend_px(rgb, w, h, x, y0, cr, cg, cb, 0.85);
            blend_px(rgb, w, h, x, y1, cr, cg, cb, 0.85);
        }
        for y in y0..=y1 {
            blend_px(rgb, w, h, x0, y, cr, cg, cb, 0.85);
            blend_px(rgb, w, h, x1, y, cr, cg, cb, 0.85);
        }
    }
}

fn draw_crosshair_rgb(rgb: &mut [u8], w: u32, h: u32, dx: f64, dy: f64) {
    let cx = (dx.clamp(0.0, 1.0) * w as f64).round() as i32;
    let cy = (dy.clamp(0.0, 1.0) * h as f64).round() as i32;
    for d in -18..=18 {
        blend_px(rgb, w, h, cx + d, cy, 239, 68, 68, 0.95);
        blend_px(rgb, w, h, cx + d, cy + 1, 239, 68, 68, 0.95);
        blend_px(rgb, w, h, cx, cy + d, 239, 68, 68, 0.95);
        blend_px(rgb, w, h, cx + 1, cy + d, 239, 68, 68, 0.95);
    }
    for deg in 0..72 {
        let rad = (deg as f64) * std::f64::consts::TAU / 72.0;
        let rx = cx + (rad.cos() * 14.0).round() as i32;
        let ry = cy + (rad.sin() * 14.0).round() as i32;
        blend_px(rgb, w, h, rx, ry, 239, 68, 68, 0.95);
    }
}

/// BGRA → RGB, 超过 max_edge 时做盒式降采样 (每个目标像素取源块的平均值)。
/// 盒式而不是最近邻: 截图要拿给模型看文字, 最近邻会把小字抽成噪点。
fn to_rgb_scaled(src: &[u8], w: u32, h: u32, max_edge: u32) -> (Vec<u8>, u32, u32) {
    let (ow, oh) = if w.max(h) > max_edge {
        let scale = max_edge as f64 / w.max(h) as f64;
        (
            ((w as f64 * scale).round() as u32).max(1),
            ((h as f64 * scale).round() as u32).max(1),
        )
    } else {
        (w, h)
    };

    let mut out = vec![0u8; (ow * oh * 3) as usize];
    for oy in 0..oh {
        let y0 = (oy * h) / oh;
        let y1 = (((oy + 1) * h) / oh).max(y0 + 1);
        for ox in 0..ow {
            let x0 = (ox * w) / ow;
            let x1 = (((ox + 1) * w) / ow).max(x0 + 1);
            let (mut r, mut g, mut b, mut n) = (0u32, 0u32, 0u32, 0u32);
            for y in y0..y1.min(h) {
                for x in x0..x1.min(w) {
                    let i = ((y * w + x) * 4) as usize;
                    b += src[i] as u32;
                    g += src[i + 1] as u32;
                    r += src[i + 2] as u32;
                    n += 1;
                }
            }
            let n = n.max(1);
            let o = ((oy * ow + ox) * 3) as usize;
            out[o] = (r / n) as u8;
            out[o + 1] = (g / n) as u8;
            out[o + 2] = (b / n) as u8;
        }
    }
    (out, ow, oh)
}

/// 抓一份 BGRA 像素。先 PrintWindow (窗口自己的内容, 不受遮挡影响),
/// 不成再 BitBlt 屏幕对应区域 (那一刻它得是可见的)。
///
/// Qt / WPS 这类 GPU 窗 PrintWindow 经常**回报成功但图是纯黑**, 所以黑图也算失败,
/// 改从屏幕 DC 抓。
fn grab_bgra(hwnd: HWND, rect: RECT, w: i32, h: i32) -> Result<(Vec<u8>, u32, u32), String> {
    unsafe {
        let screen = GetDC(None);
        if screen.0.is_null() {
            return Err("拿不到屏幕 DC".into());
        }
        let mem = CreateCompatibleDC(Some(screen));
        let bmp = CreateCompatibleBitmap(screen, w, h);
        let old = SelectObject(mem, bmp.into());

        /* PW_RENDERFULLCONTENT = 2: 不传它的话 Electron / UWP 窗口经常抓出一片白 */
        let mut printed =
            !hwnd.0.is_null() && PrintWindow(hwnd, mem, PRINT_WINDOW_FLAGS(2)).as_bool();

        let mut info = BITMAPINFO::default();
        info.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        info.bmiHeader.biWidth = w;
        info.bmiHeader.biHeight = -h;
        info.bmiHeader.biPlanes = 1;
        info.bmiHeader.biBitCount = 32;
        info.bmiHeader.biCompression = BI_RGB.0;

        let mut buf = vec![0u8; (w * h * 4) as usize];
        let mut got = if printed {
            GetDIBits(
                mem,
                bmp,
                0,
                h as u32,
                Some(buf.as_mut_ptr() as *mut _),
                &mut info,
                DIB_RGB_COLORS,
            )
        } else {
            0
        };
        if got == 0 || almost_black(&buf) {
            printed = BitBlt(mem, 0, 0, w, h, Some(screen), rect.left, rect.top, SRCCOPY).is_ok();
            if printed {
                got = GetDIBits(
                    mem,
                    bmp,
                    0,
                    h as u32,
                    Some(buf.as_mut_ptr() as *mut _),
                    &mut info,
                    DIB_RGB_COLORS,
                );
            }
        }

        SelectObject(mem, old);
        let _ = DeleteObject(bmp.into());
        let _ = DeleteDC(mem);
        ReleaseDC(None, screen);

        if got == 0 {
            return Err("GetDIBits 拿不到位图".into());
        }
        if !printed {
            return Err("窗口既 PrintWindow 失败也抓不到屏幕区域 (最小化时就是这样)".into());
        }
        Ok((buf, w as u32, h as u32))
    }
}

fn almost_black(buf: &[u8]) -> bool {
    if buf.len() < 16 {
        return false;
    }
    let mut sum = 0u64;
    let mut n = 0u64;
    let mut i = 0usize;
    while i + 2 < buf.len() {
        sum += buf[i] as u64 + buf[i + 1] as u64 + buf[i + 2] as u64;
        n += 1;
        i += 4 * 23;
    }
    n > 0 && (sum / n) < 10
}
