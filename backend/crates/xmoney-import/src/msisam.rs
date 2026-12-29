//! The custom MSISAM engine (issue #36, stage 2d, ADR-033): the port
//! of Jackcess' `MSISAMCryptCodecHandler` + `getOldDecryptionKey`.
//!
//! jetdb has no MSISAM engine — its page-0 signature check rejects
//! "MSISAM Database" before it reads anything. But `MSISAMFormat`
//! *extends* `Jet4Format`: the same TDEF layout, the same 4096-byte
//! pages, the same header. The only MSISAM-specific piece is the page
//! codec — Jackcess' `MSISAMCryptCodecHandler.create` dispatches on
//! the byte at absolute offset `0x298`:
//!
//! - **legacy** (`flags & 0x06 == 0` — `papa.mny`): pages 1..=14 are
//!   RC4'd with the Jet-style key `(encodingKey ^ page).to_le_bytes()`
//!   where the `encodingKey` derives from the **creation date**, not
//!   the password — which is why Jackcess never verifies a legacy
//!   password at open and `MnyHelper` compares it against the stored
//!   value instead (the ladder lives in [`crate::native`]).
//! - **modern** (`flags & 0x06 != 0`): pages 1..=14 are RC4'd with
//!   `passwordDigest(16) ++ (baseSalt ^ LE(page))` — MD5, or SHA1
//!   behind the `0x20` flag, over the uppercased password in the DB
//!   charset (UTF-16LE: `Jet4Format.defineCharset()`). The handler's
//!   constructor verifies the password against the 4-byte check at
//!   `0x2e9 + masked[0x72]` (`InvalidCredentialsException`).
//!
//! The engine runs as **image + patch**: [`crate::native::MsisamDb`]
//! reads the whole file into memory, decodes the encrypted pages in
//! place ([`decode_pages`]), patches page 0 ([`patch_for_jetdb`] —
//! Jet4's signature, and the db_key field pre-XORed with jetdb's
//! fixed-key RC4 keystream so jetdb's own `decrypt_header` leaves it
//! zero → `decrypt_page` becomes a no-op), and hands the image to
//! `PageReader::open_reader` — jetdb's entire stack (catalog, TDEFs,
//! rows, properties) runs unchanged on top.
//!
//! All offsets were verified against the Jackcess 5.0.4 +
//! jackcess-encrypt 5.0.2 sources; the end-to-end pin is the papa.mny
//! parity gate in [`crate::native`]'s tests (60 tables / 19,954 rows /
//! byte-identical export against the Java reference).

use digest::Digest;
use md5::Md5;
use sha1::Sha1;

/// The Jet page size (`MSISAMFormat extends Jet4Format`).
pub(crate) const PAGE_SIZE: usize = 4096;
/// Jackcess' `MSISAM_MAX_ENCRYPTED_PAGE` (0xE): only pages 1..=14
/// carry the codec — every later page is read raw.
pub(crate) const MAX_ENCODED_PAGE: u32 = 0xE;
/// `ENCRYPTION_FLAGS_OFFSET` (0x298) — the codec dispatch byte,
/// outside the masked header region (read raw).
pub(crate) const ENCRYPTION_FLAGS: usize = 0x298;
/// `NEW_ENCRYPTION` (0x6): `flags & it != 0` → the modern handler.
pub(crate) const NEW_ENCRYPTION: u8 = 0x06;
/// `USE_SHA1` (0x20): the modern digest choice.
pub(crate) const USE_SHA1: u8 = 0x20;
/// `SALT_OFFSET` (0x72 = 114) as a **masked-region** index
/// (114 − 24): the creation-date bytes, shared by the password mask,
/// the legacy key and the modern salt.
pub(crate) const SALT: usize = 0x72 - 24;
/// `CRYPT_CHECK_START` (0x2e9) — absolute, outside the masked region.
pub(crate) const CRYPT_CHECK_START: usize = 0x2e9;
/// jetdb's fixed header key — its `decrypt_header` RC4s the region
/// 24..152 with this; [`patch_for_jetdb`] pre-inverts it.
const HEADER_RC4_KEY: [u8; 4] = [0xC7, 0xDA, 0x39, 0x6B];

/// Classic RC4 over `buf` with `key` — jetdb's `rc4_transform`
/// verbatim (the same engine Jackcess' BouncyCastle `RC4Engine`
/// runs; the fixture golden pins the agreement).
fn rc4(key: &[u8], buf: &mut [u8]) {
    // KSA
    let mut s: [u8; 256] = [0; 256];
    for (i, slot) in s.iter_mut().enumerate() {
        *slot = i as u8;
    }
    let mut j: u8 = 0;
    for i in 0u8..=255 {
        let idx = i as usize;
        j = j.wrapping_add(s[idx]).wrapping_add(key[idx % key.len()]);
        s.swap(idx, j as usize);
    }
    // PRGA
    let mut i: u8 = 0;
    let mut j: u8 = 0;
    for byte in buf.iter_mut() {
        i = i.wrapping_add(1);
        j = j.wrapping_add(s[i as usize]);
        s.swap(i as usize, j as usize);
        let k = s[(s[i as usize].wrapping_add(s[j as usize])) as usize];
        *byte ^= k;
    }
}

/// Patches page 0 of the in-memory image so jetdb's stack reads it as
/// a Jet4 database with a zero db_key:
///
/// - the signature field (4..20) becomes `Standard Jet DB\0` (the
///   version byte at 20 is already Jet4's `0x01`);
/// - the db_key field (62..66) becomes the fixed-key RC4 **keystream**
///   bytes at region indices 38..42 — jetdb's `decrypt_header` XORs
///   the region with that keystream, so the field decrypts to zeros
///   and `decrypt_page` (db_key == 0 → no-op) leaves the pre-decoded
///   pages untouched.
///
/// Needs the masked region present (≥ 152 bytes — the caller checks
/// via [`crate::format::masked_header`]).
pub(crate) fn patch_for_jetdb(image: &mut [u8]) {
    image[4..20].copy_from_slice(b"Standard Jet DB\0");
    let mut ks = [0u8; 128];
    rc4(&HEADER_RC4_KEY, &mut ks);
    image[62..66].copy_from_slice(&ks[38..42]);
}

/// The legacy MSISAM key — Jackcess' `getOldDecryptionKey`, verbatim:
///
/// 1. `encodingKey` = the creation-date u64's low 4 bytes (absolute
///    114..118);
/// 2. `fullHashData` = the password region (absolute 66..146):
///    `readPasswordRegion` unmasks its first 40 bytes with the date
///    key, then `getOldDecryptionKey` unmasks the **trailing** 20
///    (absolute 126..146) with the same key;
/// 3. `hashData[pos] = fullHashData[pos * 2]` (the 40 even bytes),
///    folded into the key as `h ^= byte << (pos % 0x18)`;
/// 4. the engine name (absolute 4..19 — outside the masked region,
///    read raw) folded the same way.
///
/// `masked` is the demasked header region (128 bytes, absolute
/// 24..152); `image` is the raw file.
pub(crate) fn legacy_key(masked: &[u8; 128], image: &[u8]) -> u32 {
    let mut h = u32::from_le_bytes(masked[90..94].try_into().expect("4-byte slice"));
    let mask = crate::format::pwd_mask(masked);
    let mut region = [0u8; 80];
    region.copy_from_slice(&masked[42..122]);
    for i in 0..40 {
        region[i] ^= mask[i % 4];
    }
    for i in 0..20 {
        region[60 + i] ^= mask[i % 4];
    }
    for pos in 0..40 {
        h ^= (region[pos * 2] as u32) << (pos % 0x18);
    }
    for pos in 0..15 {
        h ^= (image[4 + pos] as u32) << (pos % 0x18);
    }
    h
}

/// The modern handler's password digest — `createPasswordDigest`:
/// MD5, or SHA1 behind `use_sha1`, over the uppercased password
/// encoded UTF-16LE (`Jet4Format.defineCharset()` — the code page is
/// irrelevant for MSISAM/Jet4) into a 40-byte zero-padded buffer,
/// truncated to 16 bytes. `None` digests the zero buffer (Jackcess'
/// `CryptCodecProvider(null)` passes `""`).
pub(crate) fn password_digest(password: Option<&str>, use_sha1: bool) -> [u8; 16] {
    let mut buf = [0u8; 40];
    if let Some(p) = password {
        let mut n = 0;
        for unit in p.to_uppercase().encode_utf16() {
            if n + 2 > buf.len() {
                break;
            }
            buf[n] = unit as u8;
            buf[n + 1] = (unit >> 8) as u8;
            n += 2;
        }
    }
    let full: Vec<u8> = if use_sha1 {
        Sha1::digest(&buf).to_vec()
    } else {
        Md5::digest(&buf).to_vec()
    };
    full[..16].try_into().expect("16-byte truncation")
}

/// The modern handler's password check — `verifyPassword`: the 4 bytes
/// at `CRYPT_CHECK_START + masked[SALT]`, RC4'd with the 24-byte
/// verification key (digest ++ 8 salt bytes), must equal the base salt
/// (the salt's first 4 bytes). All-zero check bytes = "no password
/// stored" → the check is skipped (`isBlankKey`) and passes.
pub(crate) fn modern_password_ok(image: &[u8], masked: &[u8; 128], digest: &[u8; 16]) -> bool {
    let salt: [u8; 8] = masked[SALT..SALT + 8].try_into().expect("8-byte slice");
    let base: [u8; 4] = masked[SALT..SALT + 4].try_into().expect("4-byte slice");
    let check_start = CRYPT_CHECK_START + masked[SALT] as usize;
    let Some(check) = image.get(check_start..check_start + 4) else {
        return true; // a truncated file: nothing to verify against
    };
    if check.iter().all(|&b| b == 0) {
        return true;
    }
    let mut key = Vec::with_capacity(24);
    key.extend_from_slice(digest);
    key.extend_from_slice(&salt);
    let mut probe = [0u8; 4];
    probe.copy_from_slice(check);
    rc4(&key, &mut probe);
    probe == base
}

/// RC4-decodes the encrypted pages (1..=`MAX_ENCODED_PAGE`) of the
/// image in place; `page_key(page)` is the per-page RC4 key (the
/// Jet-style `(key ^ page).to_le_bytes()` for legacy, the
/// digest-mixed key for modern). Pages past the end of a short image
/// stop the loop.
pub(crate) fn decode_pages(image: &mut [u8], page_key: impl Fn(u32) -> Vec<u8>) {
    for page in 1..=MAX_ENCODED_PAGE {
        let start = page as usize * PAGE_SIZE;
        let end = start + PAGE_SIZE;
        if end > image.len() {
            break;
        }
        rc4(&page_key(page), &mut image[start..end]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rc4_is_an_involution() {
        let key = [0x01, 0x02, 0x03, 0x04];
        let mut data: Vec<u8> = (0..64u8).collect();
        let original = data.clone();
        rc4(&key, &mut data);
        rc4(&key, &mut data);
        assert_eq!(data, original);
    }

    #[test]
    fn the_header_keystream_matches_jetdb() {
        // jetdb's own unit test pins the first 8 keystream bytes of
        // the fixed key — the same bytes `BASE_HEADER_MASK` is made
        // of (the two demasks are equivalent, verified against every
        // reference file).
        let mut ks = [0u8; 128];
        rc4(&HEADER_RC4_KEY, &mut ks);
        assert_eq!(&ks[..8], &[0xb5, 0x6f, 0x03, 0x62, 0x61, 0x08, 0xc2, 0x55]);
    }

    #[test]
    fn patching_makes_jetdb_see_a_zero_db_key() {
        // Simulate jetdb's page-0 handling over a patched image: the
        // fixed-key RC4 over 24..152 must leave zeros at 62..66 (the
        // db_key field), and the signature must be Jet4's.
        let mut image = vec![0xffu8; 4096];
        patch_for_jetdb(&mut image);
        assert_eq!(&image[4..20], b"Standard Jet DB\0");
        rc4(&HEADER_RC4_KEY, &mut image[24..152]);
        assert_eq!(&image[62..66], &[0, 0, 0, 0]);
    }

    #[test]
    fn the_legacy_key_depends_on_the_date_and_the_engine_name() {
        let mut masked = [0u8; 128];
        masked[90..98].copy_from_slice(&4.0f64.to_bits().to_le_bytes());
        let mut image = vec![0u8; 4096];
        image[4..19].copy_from_slice(b"MSISAM Database");
        let k1 = legacy_key(&masked, &image);
        // A different creation date → a different key (the date key
        // folds into the password region).
        let mut masked2 = masked;
        masked2[90..98].copy_from_slice(&5.0f64.to_bits().to_le_bytes());
        assert_ne!(k1, legacy_key(&masked2, &image));
        // A different engine name → a different key (step 2 folds it
        // into the same accumulator).
        let mut image2 = image.clone();
        image2[4] = b'N';
        assert_ne!(k1, legacy_key(&masked, &image2));
    }

    #[test]
    fn the_password_digest_folds_case_and_empty_like_java() {
        // CryptCodecProvider(null) passes "" → the zero buffer: None
        // and Some("") digest identically…
        assert_eq!(
            password_digest(None, false),
            password_digest(Some(""), false)
        );
        // …and toUpperCase(Locale.ROOT) makes casing irrelevant.
        assert_eq!(
            password_digest(Some("money-test"), false),
            password_digest(Some("MONEY-TEST"), false)
        );
        // The 0x20 flag picks SHA1 over MD5.
        assert_ne!(
            password_digest(Some("x"), false),
            password_digest(Some("x"), true)
        );
        // The 40-byte buffer truncates at 20 UTF-16LE code units.
        assert_eq!(
            password_digest(Some(&"a".repeat(30)), false),
            password_digest(Some(&"a".repeat(20)), false)
        );
    }

    #[test]
    fn decode_pages_only_touches_the_first_fourteen() {
        let mut image = vec![0xa5u8; 16 * PAGE_SIZE];
        decode_pages(&mut image, |_| vec![0xffu8; 4]);
        // Pages 1..=14 moved (the key's RC4 keystream is non-trivial);
        // page 0 and page 15+ are untouched (the codec never reaches
        // them — Jackcess' MAX_ENCODED_PAGE).
        assert_eq!(&image[..PAGE_SIZE], &[0xa5u8; PAGE_SIZE]);
        assert_eq!(&image[15 * PAGE_SIZE..], &[0xa5u8; PAGE_SIZE]);
        assert!(image[PAGE_SIZE..15 * PAGE_SIZE]
            .iter()
            .any(|&b| b != 0xa5));
        // RC4 is its own inverse: a second pass restores the region.
        decode_pages(&mut image, |_| vec![0xffu8; 4]);
        assert!(image.iter().all(|&b| b == 0xa5));
    }
}