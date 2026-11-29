use std::path::PathBuf;

use clap::{Args, Subcommand, ValueEnum};
use mango_display::family::{
    Action, ActionOutput, Click, DisplayRequest, DisplayResponse, Point, ScrollDirection, Target,
};

use crate::command::{CommandError, connect, display_request, own_session};

#[derive(Subcommand)]
pub enum ComputerCommand {
    Screenshot {
        file: PathBuf,
    },
    Click(ClickArgs),
    Move {
        x: u16,
        y: u16,
    },
    Drag {
        x1: u16,
        y1: u16,
        x2: u16,
        y2: u16,
        #[arg(long)]
        modifiers: Option<String>,
    },
    Cursor,
    Type {
        text: String,
    },
    Key {
        combo: String,
        #[arg(long, default_value_t = 1)]
        repeat: u8,
    },
    Scroll {
        direction: Direction,
        #[arg(long, default_value_t = 3)]
        amount: u8,
        #[arg(long)]
        modifiers: Option<String>,
        #[arg(requires = "y")]
        x: Option<u16>,
        y: Option<u16>,
    },
}

#[derive(Args)]
pub struct ClickArgs {
    #[arg(long, conflicts_with_all = ["middle", "double", "triple"])]
    right: bool,
    #[arg(long, conflicts_with_all = ["double", "triple"])]
    middle: bool,
    #[arg(long, conflicts_with = "triple")]
    double: bool,
    #[arg(long)]
    triple: bool,
    #[arg(long)]
    modifiers: Option<String>,
    #[arg(requires = "y")]
    x: Option<u16>,
    y: Option<u16>,
}

#[derive(Clone, Copy, ValueEnum)]
pub enum Direction {
    Up,
    Down,
    Left,
    Right,
}

pub async fn run(command: ComputerCommand) -> Result<(), CommandError> {
    let (action, file) = match command {
        ComputerCommand::Screenshot { file } => (Action::Screenshot, Some(file)),
        ComputerCommand::Click(args) => (click(args), None),
        ComputerCommand::Move { x, y } => (Action::MouseMove(Point { x, y }), None),
        ComputerCommand::Drag {
            x1,
            y1,
            x2,
            y2,
            modifiers,
        } => (
            Action::LeftClickDrag {
                start: Point { x: x1, y: y1 },
                end: Point { x: x2, y: y2 },
                modifiers,
            },
            None,
        ),
        ComputerCommand::Cursor => (Action::CursorPosition, None),
        ComputerCommand::Type { text } => (Action::Type(text), None),
        ComputerCommand::Key { combo, repeat } => (Action::Key { combo, repeat }, None),
        ComputerCommand::Scroll {
            direction,
            amount,
            modifiers,
            x,
            y,
        } => (
            Action::Scroll {
                direction: match direction {
                    Direction::Up => ScrollDirection::Up,
                    Direction::Down => ScrollDirection::Down,
                    Direction::Left => ScrollDirection::Left,
                    Direction::Right => ScrollDirection::Right,
                },
                amount,
                at: point(x, y),
                modifiers,
            },
            None,
        ),
    };
    let request = DisplayRequest::Act {
        target: Target::Agent(own_session()?),
        action,
    };
    let DisplayResponse::Acted(output) = display_request(&mut connect().await?, request).await?
    else {
        return Err(CommandError::UnexpectedReply);
    };
    match (output, file) {
        (ActionOutput::Done, None) => {}
        (ActionOutput::CursorPosition(at), None) => println!("{} {}", at.x, at.y),
        (ActionOutput::Screenshot(shot), Some(file)) => {
            std::fs::write(&file, &shot.png).map_err(|source| CommandError::Write {
                path: file.clone(),
                source,
            })?;
            println!("{}x{}", shot.width, shot.height);
        }
        _ => return Err(CommandError::UnexpectedReply),
    }
    Ok(())
}

fn click(args: ClickArgs) -> Action {
    let click = Click {
        at: point(args.x, args.y),
        modifiers: args.modifiers,
    };
    if args.right {
        Action::RightClick(click)
    } else if args.middle {
        Action::MiddleClick(click)
    } else if args.double {
        Action::DoubleClick(click)
    } else if args.triple {
        Action::TripleClick(click)
    } else {
        Action::LeftClick(click)
    }
}

fn point(x: Option<u16>, y: Option<u16>) -> Option<Point> {
    Some(Point { x: x?, y: y? })
}
