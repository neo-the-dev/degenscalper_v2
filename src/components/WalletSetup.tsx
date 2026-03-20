import { useEffect, useState } from 'react';
import { Copy, CheckCircle, KeyRound, Shield, Wallet } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { generateWallet } from '../utils/wallet';
import { fetchTradingAccess } from '../utils/polymarketAuth';
import { exportWalletFromVault, getWalletVaultStatus, storeWalletInVault } from '../utils/walletVault';
import { isAuthenticationError } from '../utils/supabaseEdge';

interface WalletSetupProps {
  onWalletCreated: () => void;
}

const MIN_PASSWORD_LENGTH = 12;

interface SavedWalletState {
  walletAddress: string;
  vaultVersion: number;
  updatedAt: string | null;
}

let pendingGeneratedWallet: { address: string; privateKey: string } | null = null;

export function WalletSetup({ onWalletCreated }: WalletSetupProps) {
  const { user } = useAuth();
  const [wallet, setWallet] = useState<{ address: string; privateKey: string } | null>(() => pendingGeneratedWallet);
  const [passwordOne, setPasswordOne] = useState('');
  const [confirmPasswordOne, setConfirmPasswordOne] = useState('');
  const [passwordTwo, setPasswordTwo] = useState('');
  const [confirmPasswordTwo, setConfirmPasswordTwo] = useState('');
  const [savedWallet, setSavedWallet] = useState<SavedWalletState | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [exportError, setExportError] = useState('');
  const [showExportForm, setShowExportForm] = useState(false);
  const [exportPasswordOne, setExportPasswordOne] = useState('');
  const [exportPasswordTwo, setExportPasswordTwo] = useState('');
  const [revealedPrivateKey, setRevealedPrivateKey] = useState('');
  const [tradingAccessLoading, setTradingAccessLoading] = useState(false);
  const [tradingAccessMessage, setTradingAccessMessage] = useState('');
  const [tradingAccessError, setTradingAccessError] = useState('');

  useEffect(() => {
    if (!user) {
      setSavedWallet(null);
      return;
    }

    let cancelled = false;

    void (async () => {
      try {
        const status = await getWalletVaultStatus();
        if (cancelled) return;
        if (status.hasWallet && status.walletAddress && status.vaultVersion) {
          setSavedWallet({
            walletAddress: status.walletAddress,
            vaultVersion: status.vaultVersion,
            updatedAt: status.updatedAt,
          });
        } else {
          setSavedWallet(null);
        }
      } catch (error) {
        if (!cancelled && !isAuthenticationError(error)) {
          console.error('Failed to load wallet vault status:', error);
        }
        if (!cancelled) {
          setSavedWallet(null);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [user]);

  function handleGenerateWallet() {
    const nextWallet = generateWallet();
    pendingGeneratedWallet = nextWallet;
    setWallet(nextWallet);
    setSaveError('');
  }

  function validatePasswords() {
    if (passwordOne.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`Password one must be at least ${MIN_PASSWORD_LENGTH} characters`);
    }

    if (passwordTwo.length < MIN_PASSWORD_LENGTH) {
      throw new Error(`Password two must be at least ${MIN_PASSWORD_LENGTH} characters`);
    }

    if (passwordOne !== confirmPasswordOne) {
      throw new Error('Password one confirmation does not match');
    }

    if (passwordTwo !== confirmPasswordTwo) {
      throw new Error('Password two confirmation does not match');
    }

    if (passwordOne === passwordTwo) {
      throw new Error('Password one and password two must be different');
    }
  }

  async function handleSaveWallet() {
    if (!wallet) return;

    setLoading(true);
    setSaveError('');
    console.info('[WalletSetup] Save requested', {
      walletAddress: wallet.address,
      hasUser: Boolean(user),
      userId: user?.id ?? null,
    });

    try {
      validatePasswords();

      const result = await storeWalletInVault({
        privateKey: wallet.privateKey,
        walletAddress: wallet.address,
        passwordOne,
        passwordTwo,
      });

      setSavedWallet({
        walletAddress: result.walletAddress,
        vaultVersion: result.vaultVersion,
        updatedAt: new Date().toISOString(),
      });
      pendingGeneratedWallet = null;
      setWallet(null);
      setPasswordOne('');
      setConfirmPasswordOne('');
      setPasswordTwo('');
      setConfirmPasswordTwo('');
      setRevealedPrivateKey('');
      console.info('[WalletSetup] Wallet saved successfully', {
        walletAddress: result.walletAddress,
        vaultVersion: result.vaultVersion,
      });
      onWalletCreated();
    } catch (err: any) {
      console.error('[WalletSetup] Wallet save failed', {
        walletAddress: wallet.address,
        message: err?.message || 'Failed to save wallet',
      });
      setSaveError(err.message || 'Failed to save wallet');
    } finally {
      setLoading(false);
    }
  }

  async function handleExportWallet() {
    setLoading(true);
    setExportError('');

    try {
      const result = await exportWalletFromVault({
        passwordOne: exportPasswordOne,
        passwordTwo: exportPasswordTwo,
      });

      setRevealedPrivateKey(result.privateKey);
    } catch (err: any) {
      setExportError(err.message || 'Failed to export private key');
    } finally {
      setLoading(false);
    }
  }

  function copyToClipboard(field: string, text: string) {
    navigator.clipboard.writeText(text);
    setCopiedField(field);
    setTimeout(() => setCopiedField((current) => (current === field ? null : current)), 2000);
  }

  async function handleFetchTradingAccess() {
    if (!user) return;

    setTradingAccessLoading(true);
    setTradingAccessError('');
    setTradingAccessMessage('');

    try {
      const result = await fetchTradingAccess(user.id, { forceRefresh: true });
      if (!result.success) {
        throw new Error(result.message);
      }

      const funderText = result.funderAddress ? ` | Proxy/Funder: ${result.funderAddress}` : '';
      const signatureText = typeof result.signatureType === 'number'
        ? ` | Signature Type: ${result.signatureType}`
        : '';

      setTradingAccessMessage(`Trading access ready.${funderText}${signatureText}`);
    } catch (error: any) {
      setTradingAccessError(error?.message || 'Failed to fetch trading access.');
    } finally {
      setTradingAccessLoading(false);
    }
  }

  if (savedWallet) {
    return (
      <div className="p-8">
        <div className="max-w-2xl space-y-6">
          <h2 className="text-2xl font-mono">WALLET</h2>

          <div className="border border-white/20 p-6 space-y-4">
            <div>
              <p className="text-xs font-mono text-white/50 mb-2">ADDRESS</p>
              <div className="flex items-center gap-2">
                <p className="font-mono text-sm flex-1 break-all">{savedWallet.walletAddress}</p>
                <button
                  onClick={() => copyToClipboard('saved-address', savedWallet.walletAddress)}
                  className="p-2 hover:bg-white/10"
                >
                  {copiedField === 'saved-address' ? <CheckCircle className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div className="pt-4 border-t border-white/20">
              <p className="text-xs font-mono text-white/50 mb-2">STATUS</p>
              <p className="font-mono text-sm text-green-400">SECURE_VAULT_V{savedWallet.vaultVersion}</p>
            </div>

            <div className="pt-4 border-t border-white/20">
              <p className="text-xs font-mono text-white/50 mb-2">SECURITY MODEL</p>
              <p className="font-mono text-xs text-white/70">
                Bot-only server encryption for trading, plus two user passwords for private-key export.
              </p>
            </div>

            <div className="pt-4 border-t border-white/20">
              <div className="bg-blue-500/10 border border-blue-500/50 p-4">
                <p className="text-xs font-mono text-blue-400">
                  INFO: Fund this wallet with USDC on Polygon, import it into the wallet you use on
                  Polymarket, then click Enable Trading in Polymarket settings so the bot can resolve
                  the proxy wallet again.
                </p>
                <div className="mt-4 flex flex-col gap-3 md:flex-row md:items-center">
                  <button
                    onClick={handleFetchTradingAccess}
                    disabled={tradingAccessLoading}
                    className="bg-white text-black px-4 py-2 font-mono text-xs hover:bg-white/90 disabled:bg-white/50 disabled:cursor-not-allowed"
                  >
                    {tradingAccessLoading ? 'CHECKING...' : 'FETCH TRADING ACCESS'}
                  </button>
                  <p className="text-[11px] font-mono text-white/60">
                    Use this right after you click Enable Trading on Polymarket to refresh the proxy wallet and API credentials.
                  </p>
                </div>
                {tradingAccessMessage && (
                  <div className="mt-3 border border-green-500/40 bg-green-500/10 px-3 py-2">
                    <p className="text-xs font-mono text-green-400">{tradingAccessMessage}</p>
                  </div>
                )}
                {tradingAccessError && (
                  <div className="mt-3 border border-red-500/40 bg-red-500/10 px-3 py-2">
                    <p className="text-xs font-mono text-red-400">{tradingAccessError}</p>
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="border border-yellow-500/40 bg-yellow-500/10 p-6 space-y-4">
            <div className="flex items-center gap-3">
              <KeyRound className="w-5 h-5 text-yellow-400" />
              <h3 className="font-mono text-sm text-yellow-400">EXPORT PRIVATE KEY</h3>
            </div>

            <p className="text-xs font-mono text-white/70">
              To reveal your private key again, enter both passwords that were set when this wallet was generated.
            </p>

            {!showExportForm ? (
              <button
                onClick={() => {
                  setShowExportForm(true);
                  setExportError('');
                }}
                className="bg-white text-black px-4 py-2 font-mono text-xs hover:bg-white/90"
              >
                UNLOCK EXPORT
              </button>
            ) : (
              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-mono text-white/70 mb-2">PASSWORD ONE</label>
                  <input
                    type="password"
                    value={exportPasswordOne}
                    onChange={(e) => setExportPasswordOne(e.target.value)}
                    className="w-full bg-black border border-white/30 px-4 py-2 font-mono text-sm focus:outline-none focus:border-white"
                    placeholder="Your first wallet password"
                  />
                </div>

                <div>
                  <label className="block text-xs font-mono text-white/70 mb-2">PASSWORD TWO</label>
                  <input
                    type="password"
                    value={exportPasswordTwo}
                    onChange={(e) => setExportPasswordTwo(e.target.value)}
                    className="w-full bg-black border border-white/30 px-4 py-2 font-mono text-sm focus:outline-none focus:border-white"
                    placeholder="Your second wallet password"
                  />
                </div>

                {exportError && (
                  <div className="bg-red-500/10 border border-red-500/50 px-4 py-2 font-mono text-sm text-red-400">
                    ERROR: {exportError}
                  </div>
                )}

                <div className="flex gap-3">
                  <button
                    onClick={handleExportWallet}
                    disabled={loading || !exportPasswordOne || !exportPasswordTwo}
                    className="flex-1 bg-white text-black px-4 py-2 font-mono text-xs hover:bg-white/90 disabled:bg-white/50 disabled:cursor-not-allowed"
                  >
                    {loading ? 'VERIFYING...' : 'EXPORT PRIVATE KEY'}
                  </button>

                  <button
                    onClick={() => {
                      setShowExportForm(false);
                      setExportPasswordOne('');
                      setExportPasswordTwo('');
                      setExportError('');
                      setRevealedPrivateKey('');
                    }}
                    className="px-4 py-2 font-mono text-xs border border-white/30 hover:bg-white/10"
                  >
                    CANCEL
                  </button>
                </div>

                {revealedPrivateKey && (
                  <div className="border border-red-500/40 bg-red-500/10 p-4 space-y-3">
                    <p className="text-xs font-mono text-red-300">
                      Sensitive data is visible. Clear it when you are done.
                    </p>
                    <div className="flex items-center gap-2">
                      <p className="font-mono text-sm flex-1 break-all bg-black/50 p-2">
                        {revealedPrivateKey}
                      </p>
                      <button
                        onClick={() => copyToClipboard('export-key', revealedPrivateKey)}
                        className="p-2 hover:bg-white/10"
                      >
                        {copiedField === 'export-key' ? <CheckCircle className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                      </button>
                    </div>
                    <button
                      onClick={() => setRevealedPrivateKey('')}
                      className="text-xs font-mono text-red-300 hover:text-red-200"
                    >
                      CLEAR EXPORTED KEY
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="p-8">
      <div className="max-w-2xl space-y-6">
        <h2 className="text-2xl font-mono">WALLET SETUP</h2>

        {!wallet ? (
          <div className="space-y-6">
            <div className="border border-red-500/40 bg-red-500/10 p-6">
              <div className="flex items-start gap-3">
                <Shield className="w-5 h-5 text-red-400 mt-0.5" />
                <div>
                  <h3 className="font-mono text-sm text-red-400 mb-2">SECURITY RESET</h3>
                  <p className="text-sm text-white/70">
                    Legacy wallet storage was retired. Everyone must generate and save a new wallet
                    through the secure vault before live trading can resume.
                  </p>
                </div>
              </div>
            </div>

            <div className="border border-blue-500/20 bg-blue-500/5 p-6">
              <h3 className="font-mono text-lg mb-3 text-blue-400">SETUP: Using Your Polymarket Wallet</h3>
              <ol className="text-sm text-white/70 space-y-2 list-decimal list-inside mb-4">
                <li>Generate and save the wallet in this tab</li>
                <li>Import that wallet into the browser wallet you use with Polymarket</li>
                <li>Visit <a href="https://polymarket.com/settings" target="_blank" rel="noopener noreferrer" className="text-blue-400 underline">polymarket.com/settings</a></li>
                <li>Click <strong>Enable Trading</strong> for that wallet</li>
                <li>Return here and start the bot after the proxy wallet is detected again</li>
              </ol>
              <p className="text-xs text-yellow-400 border border-yellow-500/30 bg-yellow-500/10 p-3">
                IMPORTANT: Saving a new wallet resets cached live credentials and stops any running bot session.
              </p>
            </div>

            <div className="border border-white/20 p-6">
              <div className="flex items-start gap-4">
                <Wallet className="w-8 h-8 flex-shrink-0" />
                <div>
                  <h3 className="font-mono text-lg mb-2">Generate New Secure Wallet</h3>
                  <p className="text-sm text-white/70 mb-4">
                    The private key will be wrapped for bot-only server decryption and separately
                    protected by two passwords for user export.
                  </p>
                  <button
                    onClick={handleGenerateWallet}
                    className="bg-white text-black px-6 py-2 font-mono text-sm hover:bg-white/90"
                  >
                    GENERATE NEW WALLET
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="border border-green-500/50 bg-green-500/10 p-6">
              <p className="text-sm font-mono text-green-400 mb-4">WALLET GENERATED SUCCESSFULLY</p>

              <div className="space-y-4">
                <div>
                  <p className="text-xs font-mono text-white/50 mb-2">ADDRESS</p>
                  <div className="flex items-center gap-2">
                    <p className="font-mono text-sm flex-1 break-all bg-black/50 p-2">{wallet.address}</p>
                    <button
                      onClick={() => copyToClipboard('generated-address', wallet.address)}
                      className="p-2 hover:bg-white/10"
                    >
                      {copiedField === 'generated-address' ? <CheckCircle className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <p className="text-xs font-mono text-white/50 mb-2">PRIVATE KEY</p>
                  <div className="flex items-center gap-2">
                    <p className="font-mono text-sm flex-1 break-all bg-black/50 p-2">{wallet.privateKey}</p>
                    <button
                      onClick={() => copyToClipboard('generated-key', wallet.privateKey)}
                      className="p-2 hover:bg-white/10"
                    >
                      {copiedField === 'generated-key' ? <CheckCircle className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div className="border border-white/20 p-6 space-y-4">
              <h3 className="font-mono text-lg">Save Into Secure Vault</h3>

              <div className="bg-blue-500/10 border border-blue-500/30 p-4">
                <p className="text-xs font-mono text-blue-300">
                  Set two different passwords. Both will be required any time you export the private key later.
                </p>
              </div>

              <div>
                <label className="block text-xs font-mono text-white/70 mb-2">PASSWORD ONE</label>
                <input
                  type="password"
                  value={passwordOne}
                  onChange={(e) => setPasswordOne(e.target.value)}
                  className="w-full bg-black border border-white/30 px-4 py-2 font-mono text-sm focus:outline-none focus:border-white"
                  placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
                />
              </div>

              <div>
                <label className="block text-xs font-mono text-white/70 mb-2">CONFIRM PASSWORD ONE</label>
                <input
                  type="password"
                  value={confirmPasswordOne}
                  onChange={(e) => setConfirmPasswordOne(e.target.value)}
                  className="w-full bg-black border border-white/30 px-4 py-2 font-mono text-sm focus:outline-none focus:border-white"
                />
              </div>

              <div>
                <label className="block text-xs font-mono text-white/70 mb-2">PASSWORD TWO</label>
                <input
                  type="password"
                  value={passwordTwo}
                  onChange={(e) => setPasswordTwo(e.target.value)}
                  className="w-full bg-black border border-white/30 px-4 py-2 font-mono text-sm focus:outline-none focus:border-white"
                  placeholder={`At least ${MIN_PASSWORD_LENGTH} characters and different from password one`}
                />
              </div>

              <div>
                <label className="block text-xs font-mono text-white/70 mb-2">CONFIRM PASSWORD TWO</label>
                <input
                  type="password"
                  value={confirmPasswordTwo}
                  onChange={(e) => setConfirmPasswordTwo(e.target.value)}
                  className="w-full bg-black border border-white/30 px-4 py-2 font-mono text-sm focus:outline-none focus:border-white"
                />
              </div>

              {saveError && (
                <div className="bg-red-500/10 border border-red-500/50 px-4 py-2 font-mono text-sm text-red-400">
                  ERROR: {saveError}
                </div>
              )}

              <button
                onClick={handleSaveWallet}
                disabled={loading || !passwordOne || !confirmPasswordOne || !passwordTwo || !confirmPasswordTwo}
                className="w-full bg-white text-black px-6 py-3 font-mono text-sm hover:bg-white/90 disabled:bg-white/50 disabled:cursor-not-allowed"
              >
                {loading ? 'SAVING...' : 'SAVE SECURE WALLET'}
              </button>
            </div>

            <div className="bg-red-500/10 border border-red-500/50 p-4">
              <p className="text-xs font-mono text-red-300">
                CRITICAL: Back up the private key and both passwords now. The bot can trade with the
                wallet after save, but exporting your private key later will require both passwords.
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
