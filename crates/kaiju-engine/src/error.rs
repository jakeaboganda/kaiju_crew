use crate::state::Phase;

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum EngineError {
    #[error("command not allowed in phase {0:?}")]
    WrongPhase(Phase),
    #[error("unknown pilot {0}")]
    UnknownPilot(u8),
    #[error("lobby is full (max 6 pilots)")]
    LobbyFull,
    #[error("need 2-6 pilots, each with a station, to start")]
    CrewNotReady,
    #[error("unknown station `{0}`")]
    UnknownStation(String),
    #[error("station already claimed")]
    StationTaken,
    #[error("card instance {0} is not in that pilot's hand")]
    CardNotInHand(u32),
    #[error("card is unplayable")]
    Unplayable,
    #[error("not enough energy: need {need}, have {have}")]
    NotEnoughEnergy { need: i32, have: i32 },
    #[error("invalid target")]
    InvalidTarget,
    #[error("sync meter is not ready")]
    SyncNotReady,
    #[error("invalid choice")]
    InvalidChoice,
    #[error("already chosen")]
    AlreadyChosen,
    #[error("invalid cosmetic: {0}")]
    InvalidCosmetic(String),
    #[error("unsupported player count {0}")]
    UnsupportedPlayerCount(usize),
}
