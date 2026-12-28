use std::collections::HashMap;
use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Weak};

use iroh::address_lookup::MemoryLookup;
use iroh::{Endpoint, EndpointId, RelayUrl};
use tokio::sync::watch;

use crate::transport::TransportError;

type Registrations = HashMap<(EndpointId, RelayUrl), Weak<Registration>>;

/// A relay routes each identity to its newest connection. Independent sockets for
/// hosting and dialing would leave the older role unreachable.
#[derive(Debug, Default)]
pub(super) struct InternetEndpoints {
    registrations: tokio::sync::Mutex<Registrations>,
}

#[derive(Debug)]
pub(super) struct Registration {
    pub(super) endpoint: Endpoint,
    pub(super) lookup: MemoryLookup,
    hosting: AtomicBool,
}

impl InternetEndpoints {
    pub(super) async fn get_or_bind(
        &self,
        id: EndpointId,
        relay: RelayUrl,
        lookup: MemoryLookup,
        bind: impl Future<Output = Result<Endpoint, TransportError>>,
    ) -> Result<Arc<Registration>, TransportError> {
        // Serialize the first bind as well. Even a short-lived duplicate displaces
        // the live endpoint before the manager can discard the losing bind.
        let mut registrations = self.registrations.lock().await;
        registrations.retain(|_, entry| entry.strong_count() > 0);
        let key = (id, relay);
        if let Some(existing) = registrations.get(&key).and_then(Weak::upgrade) {
            if !existing.endpoint.is_closed() {
                return Ok(existing);
            }
        }
        let registration = Arc::new(Registration {
            endpoint: bind.await?,
            lookup,
            hosting: AtomicBool::new(false),
        });
        registrations.insert(key, Arc::downgrade(&registration));
        Ok(registration)
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Role {
    Host,
    Client,
}

#[derive(Debug)]
pub(super) struct Lease {
    role: Role,
    registration: watch::Sender<Option<Arc<Registration>>>,
}

impl Lease {
    pub(super) fn acquire(
        registration: Arc<Registration>,
        role: Role,
    ) -> Result<Self, TransportError> {
        if role == Role::Host && registration.hosting.swap(true, Ordering::AcqRel) {
            return Err(TransportError::BindFailed(
                "Internet listener already active".into(),
            ));
        }
        Ok(Self {
            role,
            registration: watch::Sender::new(Some(registration)),
        })
    }

    pub(super) fn set_alpns(&self, alpns: Vec<Vec<u8>>) {
        let guard = self.registration.borrow();
        if let Some(registration) = guard.as_ref() {
            registration.endpoint.set_alpns(alpns);
        }
    }

    pub(super) async fn while_open<T>(
        lease: Option<&Self>,
        operation: impl Future<Output = T>,
    ) -> Option<T> {
        let Some(lease) = lease else {
            return Some(operation.await);
        };
        let mut registration = lease.registration.subscribe();
        tokio::select! {
            biased;
            _ = registration.wait_for(Option::is_none) => None,
            output = operation => Some(output),
        }
    }

    /// Exactly the final role closes the socket, including concurrent closes.
    pub(super) fn release(&self) -> Option<Endpoint> {
        let registration = self.registration.send_replace(None)?;
        if self.role == Role::Host {
            registration.endpoint.set_alpns(Vec::new());
            registration.hosting.store(false, Ordering::Release);
        }
        Arc::into_inner(registration).map(|registration| registration.endpoint)
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        self.release();
    }
}
