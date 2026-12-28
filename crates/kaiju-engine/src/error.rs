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
    #[error("that bucket is already clear")]
    NoSuchBucket,
    #[error("no icon on that card fits this bucket")]
    NoMatch,
    #[error("special is not charged")]
    SpecialNotReady,
    #[error("the special would do nothing right now")]
    SpecialNoEffect,
    #[error("you still have cards")]
    NotOutOfCards,
    #[error("emergency reload is locked at one hull plate")]
    ReloadLocked,
    #[error("sync beam is not charged")]
    SyncNotReady,
    #[error("invalid choice")]
    InvalidChoice,
    #[error("already chosen")]
    AlreadyChosen,
    #[error("invalid cosmetic: {0}")]
    InvalidCosmetic(String),
}
