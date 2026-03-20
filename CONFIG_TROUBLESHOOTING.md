# Config Upload Troubleshooting Guide

## Quick Solution

**If you're getting TOML parsing errors:**

1. **Use the "PASTE TOML" button** instead of manually pasting (Ctrl+V)
   - This automatically cleans special characters from Word/Google Docs
   - Fixes em-dashes, en-dashes, smart quotes, and other Unicode issues

2. **Or copy through Notepad first:**
   - Copy your config from Word/Docs
   - Paste into Notepad (Windows) or TextEdit (Mac in plain text mode)
   - Copy from Notepad
   - Upload or paste into the bot

## Common Errors and Fixes

### Error: "Expected '=' but '-' found"

**Cause:** Special dash characters (em-dash — or en-dash –) instead of regular hyphen (-)

**Fix:**
- Click "PASTE TOML" button (automatic fix)
- OR manually find and replace:
  - Em-dashes (—) → regular hyphen (-)
  - En-dashes (–) → regular hyphen (-)

### Error: "Invalid TOML syntax"

**Causes:**
1. Smart quotes from Word/Docs: " " instead of " "
2. Spaces in section headers: `[my section]` should be `[my.section]`
3. Unquoted string values
4. Tab characters instead of spaces

**Fix:**
- Use "PASTE TOML" button for automatic cleaning
- Or check for:
  - Replace " " with "
  - Use dots in headers: `[trading.market_types]`
  - Quote string values: `key = "value"`
  - Replace tabs with 2 spaces

### Error: "Line X: syntax error"

**Fix:**
1. Look at line X in your TOML file
2. Common issues on that line:
   - Missing quotes around string values
   - Special characters (dashes, quotes)
   - Incorrect array syntax (should use `[]`)
   - Comments with special characters

## File Upload Methods

### Method 1: Paste TOML Button (Recommended)
1. Copy your config.toml content
2. Click "PASTE TOML" button
3. Automatic cleaning applied
4. Review and save

### Method 2: Upload TOML File
1. Click "UPLOAD TOML"
2. Select your .toml file
3. Automatic cleaning applied
4. Review and save

### Method 3: Edit JSON Directly
1. Paste JSON configuration directly into text area
2. No TOML parsing needed
3. Click "SAVE CONFIGURATION"

## Character Replacement Guide

### Dashes
- ❌ Em-dash: — (U+2014)
- ❌ En-dash: – (U+2013)
- ✅ Hyphen: - (regular)

### Quotes
- ❌ Smart double quotes: " " (U+201C, U+201D)
- ❌ Smart single quotes: ' ' (U+2018, U+2019)
- ✅ Straight quotes: " " (regular)

### Spaces
- ❌ Non-breaking space (U+00A0)
- ❌ Tab character
- ✅ Regular space (2 spaces for indentation)

## Prevention Tips

1. **Use a plain text editor** for config files:
   - Notepad (Windows)
   - TextEdit in plain text mode (Mac)
   - VS Code
   - Sublime Text
   - Atom

2. **Avoid rich text editors:**
   - Microsoft Word
   - Google Docs
   - Pages
   - LibreOffice Writer

3. **If you must use Word/Docs:**
   - Always use the "PASTE TOML" button in the bot
   - Or copy through Notepad first

## Example Valid TOML

```toml
[credentials]
poly_private_key = ""
poly_funder = ""
gnosis_safe_proxy = false

[mode]
dry_run = true

[execution]
trade_size = 10

[trading.market_types]
enabled_types = ["5m", "15m", "1h"]
enabled_assets = ["BTC", "ETH", "SOL", "XRP"]

[[trading.buy_triggers]]
market_types = ["5m", "15m"]
time_left_min = 120
rev_prob_max = 0.3
price_max = 70
```

## Still Having Issues?

1. Check the error message carefully
2. Use "PASTE TOML" button for automatic fixing
3. Verify your TOML syntax at an online validator
4. Start with the example config and modify gradually
5. Check for hidden characters by copying to Notepad

## Technical Details

The bot's TOML parser:
- Cleans 15+ types of special Unicode characters
- Normalizes line endings (Windows/Unix)
- Removes zero-width characters
- Validates section headers
- Provides line-specific error messages

All cleaning is done automatically when you use "PASTE TOML" or "UPLOAD TOML".
