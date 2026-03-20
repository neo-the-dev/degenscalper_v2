import React, { useState, useEffect, useCallback } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';

export function DisclaimerModal() {
  const { user } = useAuth();
  const [isVisible, setIsVisible] = useState(false);
  const [hasAgreed, setHasAgreed] = useState(false);

  const checkFirstTimeUser = useCallback(async () => {
    if (!user) return;

    const { data } = await supabase
      .from('users')
      .select('accepted_disclaimer')
      .eq('id', user.id)
      .maybeSingle();

    if (!data?.accepted_disclaimer) {
      setIsVisible(true);
    }
  }, [user]);

  useEffect(() => {
    void checkFirstTimeUser();
  }, [checkFirstTimeUser]);

  async function handleAccept() {
    if (!user || !hasAgreed) return;

    await supabase
      .from('users')
      .update({ accepted_disclaimer: true })
      .eq('id', user.id);

    setIsVisible(false);
  }

  if (!isVisible) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
      <div className="bg-black border border-red-500/50 max-w-2xl w-full max-h-[90vh] overflow-y-auto">
        <div className="border-b border-red-500/50 bg-red-500/10 px-6 py-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <AlertTriangle className="w-6 h-6 text-red-400" />
              <h2 className="text-xl font-mono text-red-400">RISK DISCLAIMER</h2>
            </div>
          </div>
        </div>

        <div className="p-6 space-y-4">
          <div className="bg-red-500/10 border border-red-500/50 p-4">
            <p className="font-mono text-sm text-red-400 font-bold">
              WARNING: AUTOMATED TRADING INVOLVES SUBSTANTIAL RISK OF LOSS
            </p>
          </div>

          <div className="space-y-3 font-mono text-xs text-white/70 leading-relaxed">
            <p>
              By using <span className="text-white font-bold">DegenScalper</span>, you acknowledge and agree to the following:
            </p>

            <div className="space-y-2 pl-4">
              <p>
                <span className="text-white">1. NO GUARANTEE OF PROFIT:</span> Prediction market trading is highly speculative. There is no guarantee of profit, and you may lose your entire invested capital.
              </p>

              <p>
                <span className="text-white">2. AUTOMATED TRADING RISKS:</span> This bot operates autonomously based on your configuration. It may execute trades rapidly and without human intervention, potentially resulting in substantial losses.
              </p>

              <p>
                <span className="text-white">3. MARKET VOLATILITY:</span> Cryptocurrency and prediction markets are extremely volatile. Prices can fluctuate dramatically in short periods, affecting your positions.
              </p>

              <p>
                <span className="text-white">4. TECHNICAL FAILURES:</span> Software bugs, API outages, network issues, or other technical problems may cause unexpected behavior or losses.
              </p>

              <p>
                <span className="text-white">5. NO INVESTMENT ADVICE:</span> This software is provided as a tool only. It does not constitute financial, investment, legal, or tax advice.
              </p>

              <p>
                <span className="text-white">6. REGULATORY COMPLIANCE:</span> You are solely responsible for compliance with all applicable laws and regulations in your jurisdiction.
              </p>

              <p>
                <span className="text-white">7. LIMITATION OF LIABILITY:</span> DegenScalper, DegenStudios, and all associated parties are not responsible for any losses, damages, or liabilities arising from your use of this software.
              </p>

              <p>
                <span className="text-white">8. USE AT YOUR OWN RISK:</span> You assume full responsibility for all trading decisions and outcomes. Never trade with funds you cannot afford to lose.
              </p>
            </div>

            <div className="bg-yellow-500/10 border border-yellow-500/50 p-3 mt-4">
              <p className="text-yellow-400">
                <span className="font-bold">IMPORTANT:</span> This software is provided "AS IS" without warranties of any kind, either express or implied. Past performance does not indicate future results.
              </p>
            </div>
          </div>

          <div className="border-t border-white/20 pt-4 mt-6">
            <label className="flex items-start gap-3 cursor-pointer group">
              <input
                type="checkbox"
                checked={hasAgreed}
                onChange={(e) => setHasAgreed(e.target.checked)}
                className="mt-1 w-4 h-4 bg-black border border-white/30 checked:bg-green-500 checked:border-green-500 cursor-pointer"
              />
              <span className="font-mono text-xs text-white/70 group-hover:text-white/90">
                I have read, understood, and agree to this disclaimer. I acknowledge that I am using this software entirely at my own risk and accept full responsibility for any losses that may occur.
              </span>
            </label>
          </div>

          <div className="flex gap-3 mt-6">
            <button
              onClick={handleAccept}
              disabled={!hasAgreed}
              className={`flex-1 px-6 py-3 font-mono text-sm border transition-colors ${
                hasAgreed
                  ? 'bg-green-500/20 border-green-500/50 text-green-400 hover:bg-green-500/30'
                  : 'bg-white/5 border-white/20 text-white/30 cursor-not-allowed'
              }`}
            >
              I ACCEPT THE RISKS
            </button>
          </div>

          <p className="text-center font-mono text-xs text-white/30 mt-4">
            Built by DegenStudios
          </p>
        </div>
      </div>
    </div>
  );
}
