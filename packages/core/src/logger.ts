import type { Logger } from '@meijiji/sdk'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'silent'

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 }

export interface CoreLogger extends Logger {
  child(name: string): CoreLogger
}

export interface LoggerOptions {
  level?: LogLevel
  name?: string
}

/** 简单的控制台日志。以后可以换成 pino 等实现，只要满足 CoreLogger 接口 */
export function createLogger(options: LoggerOptions = {}): CoreLogger {
  const threshold = LEVELS[options.level ?? 'info']
  const name = options.name ?? 'meijiji'

  const write = (level: Exclude<LogLevel, 'silent'>, message: string, args: unknown[]) => {
    if (LEVELS[level] < threshold) return
    const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} [${name}] ${message}`
    const out = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log
    out(line, ...args)
  }

  return {
    debug: (m, ...a) => write('debug', m, a),
    info: (m, ...a) => write('info', m, a),
    warn: (m, ...a) => write('warn', m, a),
    error: (m, ...a) => write('error', m, a),
    child: (child) => createLogger({ level: options.level, name: `${name}:${child}` }),
  }
}
