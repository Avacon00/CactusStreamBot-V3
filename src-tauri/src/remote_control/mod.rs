//! Handy-Fernsteuerung: ein eigener, abschaltbarer HTTP-Listener nur an einer privaten Heimnetz-Adresse.
//! Er ist vom Overlay-Gateway (Loopback) getrennt; Overlay-Tokens, Medien und Gateway-Routen sind darüber nie erreichbar.

pub mod logic;
pub mod server;
