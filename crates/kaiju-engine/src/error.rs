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
    #[error("that target is already clear")]
    NoSuchBucket,
    #[error("that card is frozen: play a Wild to break the ice")]
    CardFrozen,
    #[error("no icon on that card fits this target")]
    NoMatch,
    #[error("special is not charged")]
    SpecialNotReady,
    #[error("the special would do nothing right now")]
    SpecialNoEffect,
    #[error("you still have cards")]
    NotOutOfCards,
    #[error("emergency reload is locked at your last heart")]
    ReloadLocked,
    #[error("your mech is down")]
    MechDown,
    #[error("no actions left this turn")]
    NoActions,
    #[error("invalid choice")]
    InvalidChoice,
    #[error("finish your upgrade first")]
    UpgradeFirst,
    #[error("that map action has nothing to do right now, or is spent")]
    MapActionUnavailable,
    #[error("already chosen")]
    AlreadyChosen,
    #[error("invalid cosmetic: {0}")]
    InvalidCosmetic(String),
}
