import React, { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { XCircle, Download, BookOpen, ExternalLink, ChevronDown } from 'lucide-react';
import { cn } from '../lib/utils';
import { UserManualContent } from './UserManualContent';

export const UserManualModal: React.FC<{ isOpen: boolean, onClose: () => void }> = ({ isOpen, onClose }) => {
  if (!isOpen) return null;
  return (
      <motion.div 
        initial={{ opacity: 0 }} 
        animate={{ opacity: 1 }} 
        exit={{ opacity: 0 }}
        className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-brand-dark/40 backdrop-blur-sm"
        onClick={onClose}
      >
        <motion.div 
          initial={{ scale: 0.95, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          exit={{ scale: 0.95, opacity: 0 }}
          className="bg-white w-full max-w-4xl max-h-[80vh] shadow-2xl overflow-y-auto relative border border-brand-border"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="absolute top-0 left-0 w-full h-1 bg-brand-accent" />
          <div className="p-8 space-y-6">
            <div className="flex justify-between items-start sticky top-0 bg-white z-10 pb-4 border-b">
              <h4 className="text-2xl font-serif italic text-brand-dark">Manual do Utilizador</h4>
              <button onClick={onClose} className="text-brand-text-soft hover:text-black transition-colors"><XCircle size={24}/></button>
            </div>
            <div className="prose max-w-none text-brand-dark">
                <UserManualContent />
            </div>
          </div>
        </motion.div>
      </motion.div>
  );
};
