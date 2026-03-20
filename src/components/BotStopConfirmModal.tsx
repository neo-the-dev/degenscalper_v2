import { useEffect, useState } from 'react';
import { AlertCircle, X } from 'lucide-react';

interface Position {
  market_id: string;
  asset?: string;
  market_type?: string;
  direction?: string;
  quantity?: number;
  entry_price?: number;
  created_at: string;
}

interface BotStopConfirmModalProps {
  isOpen: boolean;
  positions: Position[];
  onConfirm: () => void;
  onCancel: () => void;
}

export function BotStopConfirmModal({ isOpen, positions, onConfirm, onCancel }: BotStopConfirmModalProps) {
  const [timeRemaining, setTimeRemaining] = useState<{ [key: string]: number }>({});

  useEffect(() => {
    if (!isOpen || positions.length === 0) return;

    const interval = setInterval(() => {
      const now = Date.now();
      const remaining: { [key: string]: number } = {};

      positions.forEach((position, index) => {
        const createdTime = new Date(position.created_at).getTime();
        const closingTime = createdTime + (24 * 60 * 60 * 1000);
        const timeLeft = Math.max(0, closingTime - now);
        remaining[`position-${index}`] = timeLeft;
      });

      setTimeRemaining(remaining);
    }, 1000);

    return () => clearInterval(interval);
  }, [isOpen, positions]);

  function formatTime(ms: number): string {
    const totalSeconds = Math.floor(ms / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    return `${hours}h ${minutes}m ${seconds}s`;
  }

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
      <div className="bg-gray-900 border border-yellow-500 rounded-lg max-w-2xl w-full max-h-[90vh] overflow-y-auto">
        <div className="p-6">
          <div className="flex items-start justify-between mb-6">
            <div className="flex items-center gap-3">
              <AlertCircle className="w-6 h-6 text-yellow-500" />
              <h2 className="text-xl font-mono text-yellow-500">BOT IS CURRENTLY ACTIVE</h2>
            </div>
            <button
              onClick={onCancel}
              className="text-gray-400 hover:text-white transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <div className="space-y-4">
            <p className="font-mono text-sm text-gray-300">
              Your bot is currently running with <span className="text-yellow-500 font-bold">{positions.length}</span> open position{positions.length !== 1 ? 's' : ''}.
            </p>

            <div className="bg-gray-800 border border-gray-700 rounded p-4 space-y-3">
              <h3 className="font-mono text-sm text-gray-400 mb-2">OPEN POSITIONS:</h3>
              {positions.map((position, index) => {
                const invested = ((position.entry_price || 0) / 100) * (position.quantity || 0);
                return (
                  <div key={index} className="bg-gray-900 border border-gray-700 rounded p-3">
                    <div className="grid grid-cols-2 gap-2 text-xs font-mono">
                      <div>
                        <span className="text-gray-500">Market:</span>
                        <span className="text-white ml-2">
                          {position.asset || ''} {position.market_type?.toUpperCase() || ''} {position.direction || ''}
                        </span>
                      </div>
                      <div>
                        <span className="text-gray-500">Contracts:</span>
                        <span className="text-white ml-2">{position.quantity || 0}</span>
                      </div>
                      <div>
                        <span className="text-gray-500">Invested:</span>
                        <span className="text-white ml-2">${invested.toFixed(2)}</span>
                      </div>
                      <div>
                        <span className="text-gray-500">Time to close:</span>
                        <span className="text-yellow-400 ml-2">
                          {timeRemaining[`position-${index}`] !== undefined
                            ? formatTime(timeRemaining[`position-${index}`])
                            : 'Calculating...'}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="bg-yellow-500 bg-opacity-10 border border-yellow-500 rounded p-4">
              <p className="font-mono text-xs text-yellow-500">
                <strong>WARNING:</strong> Changing your configuration will stop the bot immediately.
                Your open positions will remain but will not be automatically managed.
              </p>
            </div>

            <div className="flex flex-col sm:flex-row gap-3 pt-4">
              <button
                onClick={onCancel}
                className="flex-1 px-6 py-3 bg-gray-800 hover:bg-gray-700 border border-gray-600 text-white font-mono text-sm transition-colors rounded"
              >
                CANCEL - KEEP BOT RUNNING
              </button>
              <button
                onClick={onConfirm}
                className="flex-1 px-6 py-3 bg-yellow-600 hover:bg-yellow-700 border border-yellow-500 text-white font-mono text-sm transition-colors rounded"
              >
                CONFIRM - STOP BOT & SAVE CONFIG
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
