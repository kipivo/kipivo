use anyhow::Result;

const SERVICE: &str = "com.kipivo.desktop.session";

#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };

    const ITEM_NOT_FOUND: i32 = -25300;

    pub fn read(account: &str) -> Result<Option<String>> {
        match get_generic_password(SERVICE, account) {
            Ok(bytes) => Ok(Some(String::from_utf8(bytes)?)),
            Err(error) if error.code() == ITEM_NOT_FOUND => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    pub fn write(account: &str, token: &str) -> Result<()> {
        set_generic_password(SERVICE, account, token.as_bytes())?;
        Ok(())
    }

    pub fn clear(account: &str) -> Result<()> {
        match delete_generic_password(SERVICE, account) {
            Ok(()) => Ok(()),
            Err(error) if error.code() == ITEM_NOT_FOUND => Ok(()),
            Err(error) => Err(error.into()),
        }
    }
}

#[cfg(any(target_os = "linux", target_os = "windows"))]
mod platform {
    use super::*;
    use keyring::{Entry, Error};

    pub fn read(account: &str) -> Result<Option<String>> {
        match Entry::new(SERVICE, account)?.get_password() {
            Ok(token) => Ok(Some(token)),
            Err(Error::NoEntry) => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    pub fn write(account: &str, token: &str) -> Result<()> {
        Entry::new(SERVICE, account)?.set_password(token)?;
        Ok(())
    }

    pub fn clear(account: &str) -> Result<()> {
        match Entry::new(SERVICE, account)?.delete_credential() {
            Ok(()) | Err(Error::NoEntry) => Ok(()),
            Err(error) => Err(error.into()),
        }
    }
}

pub use platform::{clear, read, write};
