import { useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { Terminal } from 'lucide-react';
import { AUTH_RATE_LIMIT_MESSAGE } from '../utils/supabaseEdge';

export function Auth() {
  const [isLogin, setIsLogin] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [username, setUsername] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const { signIn, signUp } = useAuth();

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      if (isLogin) {
        await signIn(email, password);
      } else {
        if (!username) {
          setError('Username is required');
          setLoading(false);
          return;
        }
        await signUp(email, password, username);
      }
    } catch (err: any) {
      const errorMessage = err?.message || err?.error_description ||
        (typeof err === 'object' ? JSON.stringify(err) : String(err)) ||
        'Authentication failed';

      if (errorMessage.includes('timeout') || errorMessage.includes('504')) {
        setError('Server is busy. Please try again in a few seconds.');
      } else if (errorMessage === AUTH_RATE_LIMIT_MESSAGE) {
        setError('Too many authentication requests were sent. Wait about a minute, then try logging in again.');
      } else {
        setError(errorMessage);
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-black text-white flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="border border-white/20 bg-black p-8">
          <div className="flex items-center gap-3 mb-8">
            <Terminal className="w-8 h-8" />
            <h1 className="text-2xl font-mono">POLYMARKET_TRADER</h1>
          </div>

          <div className="flex gap-4 mb-6 font-mono text-sm">
            <button
              onClick={() => setIsLogin(true)}
              className={`pb-2 ${isLogin ? 'border-b-2 border-white' : 'text-white/50'}`}
            >
              LOGIN
            </button>
            <button
              onClick={() => setIsLogin(false)}
              className={`pb-2 ${!isLogin ? 'border-b-2 border-white' : 'text-white/50'}`}
            >
              REGISTER
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {!isLogin && (
              <div>
                <label className="block text-xs font-mono text-white/70 mb-2">USERNAME</label>
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full bg-black border border-white/30 px-4 py-2 font-mono text-sm focus:outline-none focus:border-white"
                  required={!isLogin}
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-mono text-white/70 mb-2">EMAIL</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full bg-black border border-white/30 px-4 py-2 font-mono text-sm focus:outline-none focus:border-white"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-mono text-white/70 mb-2">PASSWORD</label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full bg-black border border-white/30 px-4 py-2 font-mono text-sm focus:outline-none focus:border-white"
                required
              />
            </div>

            {error && (
              <div className="bg-red-500/10 border border-red-500/50 px-4 py-2 font-mono text-sm text-red-400">
                ERROR: {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full bg-white text-black px-6 py-3 font-mono text-sm hover:bg-white/90 disabled:bg-white/50 disabled:cursor-not-allowed transition-colors"
            >
              {loading ? 'PROCESSING...' : isLogin ? 'LOGIN' : 'REGISTER'}
            </button>
          </form>

          <div className="mt-6 pt-6 border-t border-white/20">
            <p className="text-xs font-mono text-white/50 text-center">
              POLYMARKET AUTO-TRADING PLATFORM v1.0
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
