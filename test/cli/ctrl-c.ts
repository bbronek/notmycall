process.once('message', (signal) => process.emit(signal as NodeJS.Signals));
