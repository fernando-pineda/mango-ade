use serde::{Deserialize, Serialize};

pub const NORMALIZED_MAX: f64 = 1000.0;

#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub fn center(&self) -> Point {
        Point {
            x: self.x + self.w / 2.0,
            y: self.y + self.h / 2.0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayGeometry {
    pub id: u32,
    pub origin_x: f64,
    pub origin_y: f64,
    pub width: f64,
    pub height: f64,
    pub scale: f64,
}

impl Default for DisplayGeometry {
    fn default() -> Self {
        Self {
            id: 0,
            origin_x: 0.0,
            origin_y: 0.0,
            width: 1280.0,
            height: 720.0,
            scale: 1.0,
        }
    }
}

impl DisplayGeometry {
    pub fn points(&self) -> (u32, u32) {
        (self.width.round() as u32, self.height.round() as u32)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CoordinateSpace {
    #[default]
    Normalized,
    FramePixels,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Mapper {
    pub display: DisplayGeometry,
    pub frame_width: u32,
    pub frame_height: u32,
    pub space: CoordinateSpace,
}

impl Mapper {
    pub fn to_screen(&self, x: f64, y: f64) -> Point {
        let (fx, fy) = match self.space {
            CoordinateSpace::Normalized => (x / NORMALIZED_MAX, y / NORMALIZED_MAX),
            CoordinateSpace::FramePixels => (
                x / f64::from(self.frame_width.max(1)),
                y / f64::from(self.frame_height.max(1)),
            ),
        };
        Point {
            x: self.display.origin_x + fx.clamp(0.0, 1.0) * self.display.width,
            y: self.display.origin_y + fy.clamp(0.0, 1.0) * self.display.height,
        }
    }

    pub fn from_screen(&self, point: Point) -> Point {
        let fx = (point.x - self.display.origin_x) / self.display.width;
        let fy = (point.y - self.display.origin_y) / self.display.height;
        match self.space {
            CoordinateSpace::Normalized => Point {
                x: (fx * NORMALIZED_MAX).round(),
                y: (fy * NORMALIZED_MAX).round(),
            },
            CoordinateSpace::FramePixels => Point {
                x: (fx * f64::from(self.frame_width)).round(),
                y: (fy * f64::from(self.frame_height)).round(),
            },
        }
    }

    pub fn rect_from_screen(&self, rect: Rect) -> Rect {
        let origin = self.from_screen(Point {
            x: rect.x,
            y: rect.y,
        });
        let end = self.from_screen(Point {
            x: rect.x + rect.w,
            y: rect.y + rect.h,
        });
        Rect {
            x: origin.x,
            y: origin.y,
            w: end.x - origin.x,
            h: end.y - origin.y,
        }
    }

    pub fn to_physical(&self, point: Point) -> Point {
        Point {
            x: ((point.x - self.display.origin_x) * self.display.scale).round(),
            y: ((point.y - self.display.origin_y) * self.display.scale).round(),
        }
    }

    pub fn contains(&self, point: Point) -> bool {
        point.x >= self.display.origin_x
            && point.y >= self.display.origin_y
            && point.x <= self.display.origin_x + self.display.width
            && point.y <= self.display.origin_y + self.display.height
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn retina_secondary() -> Mapper {
        Mapper {
            display: DisplayGeometry {
                id: 2,
                origin_x: -1512.0,
                origin_y: -200.0,
                width: 1512.0,
                height: 982.0,
                scale: 2.0,
            },
            frame_width: 1280,
            frame_height: 831,
            space: CoordinateSpace::Normalized,
        }
    }

    #[test]
    fn normalized_maps_to_global_points_on_retina_secondary_display() {
        let mapper = retina_secondary();
        assert_eq!(
            mapper.to_screen(500.0, 500.0),
            Point {
                x: -756.0,
                y: 291.0
            }
        );
        assert_eq!(
            mapper.to_screen(0.0, 0.0),
            Point {
                x: -1512.0,
                y: -200.0
            }
        );
        assert_eq!(
            mapper.to_physical(mapper.to_screen(1000.0, 1000.0)),
            Point {
                x: 3024.0,
                y: 1964.0
            }
        );
    }

    #[test]
    fn frame_pixels_scale_to_points_and_back() {
        let mapper = Mapper {
            space: CoordinateSpace::FramePixels,
            ..retina_secondary()
        };
        let point = mapper.to_screen(640.0, 415.5);
        assert!((point.x - -756.0).abs() < 1e-9);
        assert!((point.y - 291.0).abs() < 1e-9);
        assert_eq!(mapper.from_screen(point), Point { x: 640.0, y: 416.0 });
    }

    #[test]
    fn out_of_range_coordinates_clamp_to_the_display() {
        let mapper = retina_secondary();
        let point = mapper.to_screen(1400.0, -50.0);
        assert!(mapper.contains(point));
        assert_eq!(point, Point { x: 0.0, y: -200.0 });
    }

    #[test]
    fn element_rects_convert_to_model_space() {
        let mapper = Mapper {
            display: DisplayGeometry::default(),
            frame_width: 1280,
            frame_height: 720,
            space: CoordinateSpace::Normalized,
        };
        let rect = mapper.rect_from_screen(Rect {
            x: 520.0,
            y: 300.0,
            w: 240.0,
            h: 80.0,
        });
        assert_eq!(
            rect,
            Rect {
                x: 406.0,
                y: 417.0,
                w: 188.0,
                h: 111.0
            }
        );
        assert_eq!(rect.center(), Point { x: 500.0, y: 472.5 });
    }
}
